from html import escape as html_escape
from html.parser import HTMLParser
from pathlib import PurePosixPath
import re
from typing import Any, Dict, Iterator, List, Optional
from urllib.parse import quote, unquote, urlparse

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.services.instance_resolver import ResolvedNexusClientConfig

settings = get_settings()


def build_nexus_ui_url(
    service_url: str,
    repository: Optional[str] = None,
    group_id: Optional[str] = None,
    artifact_id: Optional[str] = None,
    version: Optional[str] = None,
) -> str:
    base = service_url.rstrip("/")
    if repository and group_id and artifact_id:
        query_parts = [f"maven.groupId={group_id}", f"maven.artifactId={artifact_id}"]
        if version:
            query_parts.append(f"maven.baseVersion={version}")
        return f"{base}/#browse/search/maven={quote(' AND '.join(query_parts), safe='')}"
    if repository:
        return f"{base}/#browse/browse:{quote(repository, safe='')}"
    return base


def _format_size_label(size_bytes: Optional[int], is_dir: bool = False) -> str:
    if is_dir or size_bytes is None:
        return "—"
    if size_bytes < 1024:
        return f"{size_bytes} B"
    val = float(size_bytes)
    for unit in ("KB", "MB", "GB", "TB"):
        val /= 1024.0
        if val < 1024.0 or unit == "TB":
            return f"{val:.1f} {unit}" if val >= 10 else f"{val:.2f} {unit}"
    return f"{size_bytes} B"


class _NexusTableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_tr = False
        self.in_cell = False
        self.in_a = False
        self.current_row: List[Dict[str, str]] = []
        self.current_cell_text: List[str] = []
        self.current_href: str = ""
        self.rows: List[List[Dict[str, str]]] = []

    def handle_starttag(self, tag: str, attrs: List[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t == "tr":
            self.in_tr = True
            self.current_row = []
        elif self.in_tr and t in ("td", "th"):
            self.in_cell = True
            self.current_cell_text = []
            self.current_href = ""
        elif self.in_cell and t == "a":
            self.in_a = True
            for k, v in attrs:
                if k.lower() == "href" and v and not self.current_href:
                    self.current_href = v

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self.current_cell_text.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "a":
            self.in_a = False
        elif self.in_tr and t in ("td", "th") and self.in_cell:
            self.in_cell = False
            self.current_row.append(
                {
                    "text": " ".join("".join(self.current_cell_text).split()),
                    "href": self.current_href,
                }
            )
        elif t == "tr" and self.in_tr:
            self.in_tr = False
            if self.current_row:
                self.rows.append(self.current_row)


def parse_nexus_browse_html(
    html_text: str,
    repository: str,
    current_path: str,
    service_url: str,
) -> List[Dict[str, Any]]:
    parser = _NexusTableParser()
    parser.feed(html_text or "")
    parser.close()

    norm_current = current_path.strip("/")
    entries: List[Dict[str, Any]] = []
    seen = set()

    for cells in parser.rows:
        if not cells:
            continue
        link_cell = next((c for c in cells if c.get("href")), None)
        if not link_cell:
            continue
        href = (link_cell.get("href") or "").strip()
        label = (link_cell.get("text") or "").strip()
        lower_label = label.lower()
        if (
            not href
            or href.startswith("?")
            or href.startswith("#")
            or href in ("..", "../")
            or "parent directory" in lower_label
            or lower_label in ("name", "last modified", "size", "description")
        ):
            continue

        clean_href = href.split("?")[0].split("#")[0]
        is_dir = clean_href.endswith("/") or label.endswith("/")
        raw_seg = unquote(PurePosixPath(clean_href.rstrip("/")).name or label.rstrip("/")).strip("/")
        if not raw_seg or raw_seg in (".", ".."):
            continue
        entry_path = f"{norm_current}/{raw_seg}" if norm_current else raw_seg
        key = ("dir" if is_dir else "file", entry_path)
        if key in seen:
            continue
        seen.add(key)

        last_modified = cells[1]["text"] if len(cells) > 1 and cells[1]["text"] != "—" else None
        size_text = cells[2]["text"] if len(cells) > 2 else ""
        description = cells[3]["text"] if len(cells) > 3 else ""
        size_bytes: Optional[int] = int(size_text) if re.fullmatch(r"\d+", size_text or "") else None

        base = service_url.rstrip("/")
        if href.startswith(("http://", "https://")):
            dl_url = href
        elif href.startswith("/"):
            dl_url = f"{base}{href}"
        elif is_dir:
            dl_url = f"{base}/service/rest/repository/browse/{quote(repository, safe='')}/{quote(entry_path, safe='/')}/"
        else:
            dl_url = f"{base}/repository/{quote(repository, safe='')}/{quote(entry_path, safe='/')}"

        entries.append(
            {
                "name": raw_seg,
                "path": entry_path,
                "is_dir": is_dir,
                "last_modified": last_modified,
                "size_bytes": size_bytes,
                "size_label": "—" if is_dir else (_format_size_label(size_bytes, False) if size_bytes is not None else (size_text or "—")),
                "description": description or ("Directory" if is_dir else "Artifact file"),
                "download_url": dl_url,
            }
        )

    entries.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
    return entries


def build_virtual_entries_from_paths(
    items: List[Dict[str, Any]],
    repository: str,
    current_path: str,
    service_url: str,
) -> List[Dict[str, Any]]:
    norm_current = current_path.strip("/")
    prefix = f"{norm_current}/" if norm_current else ""
    dir_map: Dict[str, Dict[str, Any]] = {}
    file_map: Dict[str, Dict[str, Any]] = {}
    base = service_url.rstrip("/")

    for item in items:
        rel_path = str(item.get("path") or "").strip("/")
        if not rel_path:
            continue
        if prefix:
            if not rel_path.startswith(prefix):
                continue
            remainder = rel_path[len(prefix):]
        else:
            remainder = rel_path
        if not remainder:
            continue

        slash_idx = remainder.find("/")
        if slash_idx >= 0:
            dir_name = remainder[:slash_idx]
            dir_path = f"{norm_current}/{dir_name}" if norm_current else dir_name
            if dir_name not in dir_map:
                dir_map[dir_name] = {
                    "name": dir_name,
                    "path": dir_path,
                    "is_dir": True,
                    "last_modified": item.get("last_modified"),
                    "size_bytes": None,
                    "size_label": "—",
                    "description": "Folder",
                    "download_url": f"{base}/service/rest/repository/browse/{quote(repository, safe='')}/{quote(dir_path, safe='/')}/"
                    if base
                    else "",
                }
        else:
            size_bytes = item.get("size_bytes")
            file_map[remainder] = {
                "name": remainder,
                "path": rel_path,
                "is_dir": False,
                "last_modified": item.get("last_modified"),
                "size_bytes": size_bytes,
                "size_label": _format_size_label(size_bytes, False),
                "description": item.get("description") or (f"sha1: {item['sha1'][:12]}" if item.get("sha1") else "Artifact"),
                "download_url": item.get("download_url")
                or (f"{base}/repository/{quote(repository, safe='')}/{quote(rel_path, safe='/')}" if base else ""),
                "asset_id": item.get("asset_id"),
                "sha1": item.get("sha1"),
                "sha256": item.get("sha256"),
                "content_type": item.get("content_type"),
            }

    return sorted(dir_map.values(), key=lambda x: x["name"].lower()) + sorted(
        file_map.values(), key=lambda x: x["name"].lower()
    )


def build_sanitized_nexus_html_document(
    repository: str,
    current_path: str,
    entries: List[Dict[str, Any]],
    source_label: str,
) -> str:
    heading = (
        f"Index of /repository/{repository}/{current_path}".rstrip("/")
        if repository
        else "Index of Nexus Repositories"
    )
    rows_html: List[str] = []
    if current_path or repository:
        rows_html.append(
            "<tr>"
            "<td class=\"name\">📁 <span>Parent Directory</span></td>"
            "<td>—</td>"
            "<td>—</td>"
            "<td>Up one level</td>"
            "</tr>"
        )
    for e in entries:
        icon = "📁" if e.get("is_dir") else "📦"
        suffix = "/" if e.get("is_dir") else ""
        badge = "dir" if e.get("is_dir") else "file"
        desc = e.get("description") or ""
        if e.get("sha1") and "sha1" not in desc.lower():
            desc = f"sha1: {str(e['sha1'])[:16]}"
        rows_html.append(
            "<tr>"
            f"<td class=\"name {badge}\">{icon} <code>{html_escape(str(e.get('name') or ''))}{suffix}</code></td>"
            f"<td>{html_escape(str(e.get('last_modified') or '—'))}</td>"
            f"<td class=\"num\">{html_escape(str(e.get('size_label') or '—'))}</td>"
            f"<td class=\"desc\">{html_escape(desc or '—')}</td>"
            "</tr>"
        )
    if not entries:
        rows_html.append(
            "<tr><td colspan=\"4\" class=\"empty\">No entries in this Nexus directory path.</td></tr>"
        )

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  body {{ margin:0; padding:18px 20px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; background:#0b0e15; color:#d5dae6; font-size:12px; }}
  .hdr {{ display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #232a3b; padding-bottom:10px; margin-bottom:12px; }}
  h1 {{ margin:0; font-size:15px; color:#ffffff; font-weight:600; }}
  .src {{ font-size:11px; color:#38c6f4; background:rgba(0,173,228,0.12); border:1px solid rgba(0,173,228,0.35); padding:2px 8px; border-radius:4px; }}
  table {{ width:100%; border-collapse:collapse; background:#111520; border:1px solid #202738; }}
  th {{ text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#7b859c; background:#151b29; padding:8px 10px; border-bottom:1px solid #232a3b; }}
  td {{ padding:7px 10px; border-bottom:1px solid #192030; color:#c8d0e0; vertical-align:middle; }}
  tr:hover td {{ background:#161d2c; }}
  td.name.dir code {{ color:#38c6f4; font-weight:600; }}
  td.name.file code {{ color:#f3f6fc; }}
  td.num {{ text-align:right; color:#9ba5ba; white-space:nowrap; }}
  td.desc {{ color:#7b859c; }}
  td.empty {{ text-align:center; padding:24px; color:#7b859c; }}
  address {{ margin-top:12px; font-style:normal; font-size:11px; color:#6b768c; }}
</style>
</head>
<body>
  <div class="hdr">
    <h1>{html_escape(heading)}</h1>
    <span class="src">{html_escape(source_label)}</span>
  </div>
  <table>
    <thead>
      <tr>
        <th>Name</th>
        <th>Last Modified</th>
        <th style="text-align:right">Size</th>
        <th>Description / Checksum</th>
      </tr>
    </thead>
    <tbody>
      {''.join(rows_html)}
    </tbody>
  </table>
  <address>Sonatype Nexus Repository HTML Directory Structure ({len(entries)} entries)</address>
</body>
</html>"""


class NexusClient:
    def __init__(self, cfg: ResolvedNexusClientConfig):
        self.cfg = cfg
        self.base_url = cfg.service_url.rstrip("/")
        self.auth = (cfg.username, cfg.api_token) if cfg.api_token else None

    def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        allow_404: bool = False,
        timeout: Optional[float] = None,
    ) -> Optional[Any]:
        url = f"{self.base_url}{path}"
        req_timeout = timeout or settings.EXTERNAL_API_TIMEOUT_SECONDS
        try:
            with httpx.Client(timeout=req_timeout) as client:
                resp = client.request(method, url, params=params, auth=self.auth)
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Nexus instance unreachable: {exc}",
            ) from exc

        if allow_404 and resp.status_code == 404:
            return None
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Nexus API {path} failed with HTTP {resp.status_code}",
            )
        if not resp.content:
            return None
        return resp.json()

    def list_repositories(self) -> List[Dict[str, Any]]:
        data = self._request("GET", "/service/rest/v1/repositories", timeout=10.0)
        return data if isinstance(data, list) else []

    def search_components(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        q: Optional[str] = None,
        continuation_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, Any] = {}
        if repository:
            params["repository"] = repository
        if group:
            params["group"] = group
        if name:
            params["name"] = name
        if version:
            params["version"] = version
        if q:
            params["q"] = q
        if continuation_token:
            params["continuationToken"] = continuation_token
        data = self._request("GET", "/service/rest/v1/search", params=params)
        return data if isinstance(data, dict) else {"items": [], "continuationToken": None}

    def search_all_components(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        q: Optional[str] = None,
        max_pages: int = 20,
    ) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        token: Optional[str] = None
        for _ in range(max_pages):
            page = self.search_components(
                repository=repository,
                group=group,
                name=name,
                version=version,
                q=q,
                continuation_token=token,
            )
            items.extend(page.get("items") or [])
            token = page.get("continuationToken")
            if not token:
                break
        return items

    def search_assets(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        sha1: Optional[str] = None,
        sha256: Optional[str] = None,
        q: Optional[str] = None,
        continuation_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        params: Dict[str, Any] = {}
        if repository:
            params["repository"] = repository
        if group:
            params["group"] = group
        if name:
            params["name"] = name
        if version:
            params["version"] = version
        if sha1:
            params["sha1"] = sha1
        if sha256:
            params["sha256"] = sha256
        if q:
            params["q"] = q
        if continuation_token:
            params["continuationToken"] = continuation_token
        data = self._request("GET", "/service/rest/v1/search/assets", params=params)
        return data if isinstance(data, dict) else {"items": [], "continuationToken": None}

    def search_all_assets(
        self,
        repository: Optional[str] = None,
        group: Optional[str] = None,
        name: Optional[str] = None,
        version: Optional[str] = None,
        sha1: Optional[str] = None,
        sha256: Optional[str] = None,
        q: Optional[str] = None,
        max_pages: int = 20,
    ) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        token: Optional[str] = None
        for _ in range(max_pages):
            page = self.search_assets(
                repository=repository,
                group=group,
                name=name,
                version=version,
                sha1=sha1,
                sha256=sha256,
                q=q,
                continuation_token=token,
            )
            items.extend(page.get("items") or [])
            token = page.get("continuationToken")
            if not token:
                break
        return items

    def get_component(self, component_id: str) -> Optional[Dict[str, Any]]:
        data = self._request(
            "GET",
            f"/service/rest/v1/components/{quote(component_id, safe='')}",
            allow_404=True,
        )
        return data if isinstance(data, dict) else None

    def get_asset(self, asset_id: str) -> Optional[Dict[str, Any]]:
        data = self._request(
            "GET",
            f"/service/rest/v1/assets/{quote(asset_id, safe='')}",
            allow_404=True,
        )
        return data if isinstance(data, dict) else None

    def fetch_browse_html(self, repository: str, path: str = "") -> Optional[str]:
        norm_path = path.strip("/")
        encoded_path = f"{quote(norm_path, safe='/')}/" if norm_path else ""
        url = f"{self.base_url}/service/rest/repository/browse/{quote(repository, safe='')}/{encoded_path}"
        try:
            with httpx.Client(timeout=12.0, follow_redirects=True) as client:
                resp = client.get(
                    url,
                    auth=self.auth,
                    headers={"Accept": "text/html,application/xhtml+xml"},
                )
        except httpx.RequestError:
            return None
        if resp.status_code >= 400:
            return None
        return resp.text

    def fetch_text_preview(
        self,
        repository: str = "",
        path: str = "",
        download_url: str = "",
        max_bytes: int = 262144,
    ) -> Dict[str, Any]:
        if download_url:
            target_url = self.validate_download_url(download_url)
        elif repository and path:
            clean_path = path.strip("/")
            target_url = f"{self.base_url}/repository/{quote(repository, safe='')}/{quote(clean_path, safe='/')}"
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Specify repository and path or download_url.",
            )
        try:
            with httpx.Client(timeout=12.0) as client:
                resp = client.get(target_url, auth=self.auth)
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed fetching preview from Nexus: {exc}",
            ) from exc
        if resp.status_code == 404:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found in Nexus.")
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Nexus returned HTTP {resp.status_code}",
            )
        raw = resp.content
        truncated = len(raw) > max_bytes
        content = raw[:max_bytes].decode("utf-8", errors="replace")
        filename = PurePosixPath(path.strip("/") or urlparse(target_url).path).name or "artifact-preview"
        return {
            "filename": filename,
            "content_type": resp.headers.get("content-type") or "text/plain",
            "size_bytes": len(raw),
            "truncated": truncated,
            "content": content,
        }

    def validate_download_url(self, download_url: str) -> str:
        parsed_target = urlparse(download_url)
        parsed_base = urlparse(self.base_url)
        if parsed_target.scheme not in ("http", "https") or parsed_target.netloc != parsed_base.netloc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Artifact download URL does not belong to the provisioned Nexus instance.",
            )
        return download_url

    def iter_asset_bytes(self, download_url: str) -> Iterator[bytes]:
        safe_url = self.validate_download_url(download_url)
        try:
            with httpx.Client(timeout=max(settings.EXTERNAL_API_TIMEOUT_SECONDS, 60.0)) as client:
                with client.stream("GET", safe_url, auth=self.auth) as resp:
                    if resp.status_code == 404:
                        raise HTTPException(
                            status_code=status.HTTP_404_NOT_FOUND,
                            detail="Artifact asset is no longer available in Nexus.",
                        )
                    if resp.status_code >= 400:
                        raise HTTPException(
                            status_code=status.HTTP_502_BAD_GATEWAY,
                            detail=f"Nexus asset download failed with HTTP {resp.status_code}",
                        )
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if chunk:
                            yield chunk
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed streaming artifact from Nexus: {exc}",
            ) from exc
