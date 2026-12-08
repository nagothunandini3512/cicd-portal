import asyncio
import json
import time
import uuid
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.services.ai.token_manager import estimate_tokens


class AICancellationError(Exception):
    pass


class AITimeoutError(Exception):
    pass


class AIUnavailableError(Exception):
    pass


class VLLMClient:
    """
    Centralized asynchronous OpenAI-compatible REST client for self-hosted vLLM
    serving Qwen/Qwen2.5-Coder-7B-Instruct. Never exposes internal endpoints to browser.
    """

    def __init__(self) -> None:
        self._global_semaphore: Optional[asyncio.Semaphore] = None
        self._global_semaphore_limit: int = 0
        self._user_semaphores: Dict[str, asyncio.Semaphore] = {}
        self._active_cancels: Dict[str, asyncio.Event] = {}
        self._request_owners: Dict[str, str] = {}
        self._health_cache: Optional[Dict[str, Any]] = None
        self._health_cache_ts: float = 0.0
        self._active_queue_depth: int = 0

    def _get_global_semaphore(self) -> asyncio.Semaphore:
        limit = max(1, int(get_settings().AI_MAX_CONCURRENT_REQUESTS or 1))
        if self._global_semaphore is None or self._global_semaphore_limit != limit:
            self._global_semaphore = asyncio.Semaphore(limit)
            self._global_semaphore_limit = limit
        return self._global_semaphore

    def _get_user_semaphore(self, user_key: str) -> asyncio.Semaphore:
        limit = max(1, int(get_settings().AI_PER_USER_CONCURRENT_REQUESTS or 1))
        if user_key not in self._user_semaphores:
            self._user_semaphores[user_key] = asyncio.Semaphore(limit)
        return self._user_semaphores[user_key]

    def _headers(self) -> Dict[str, str]:
        settings = get_settings()
        headers = {"Content-Type": "application/json"}
        if settings.AI_API_KEY and settings.AI_API_KEY.strip():
            headers["Authorization"] = f"Bearer {settings.AI_API_KEY.strip()}"
        return headers

    def register_request(self, request_id: str, user_id: str) -> asyncio.Event:
        ev = asyncio.Event()
        self._active_cancels[request_id] = ev
        self._request_owners[request_id] = user_id
        return ev

    def unregister_request(self, request_id: str) -> None:
        self._active_cancels.pop(request_id, None)
        self._request_owners.pop(request_id, None)

    def cancel_request(self, request_id: str, user_id: str) -> bool:
        owner = self._request_owners.get(request_id)
        if owner is not None and owner != user_id:
            return False
        ev = self._active_cancels.get(request_id)
        if ev:
            ev.set()
            return True
        return False

    def resolve_model_name(self, served_models: List[str]) -> str:
        configured = (get_settings().AI_MODEL or "Qwen2.5-Coder-7B-Instruct").strip()
        if not served_models:
            return configured
        if configured in served_models:
            return configured
        for m in served_models:
            if configured.lower() in m.lower() or m.lower() in configured.lower():
                return m
        return served_models[0]

    async def check_health(self, force: bool = False) -> Dict[str, Any]:
        settings = get_settings()
        if not settings.AI_ENABLED:
            return {
                "enabled": False,
                "available": False,
                "status": "Disabled",
                "configured_model": settings.AI_MODEL,
                "active_model": None,
                "served_models": [],
                "latency_ms": 0,
                "queue_depth": self._active_queue_depth,
                "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                "detail": "AI Copilot is disabled in backend configuration.",
            }

        base_url = (settings.AI_BASE_URL or "").strip().rstrip("/")
        if not base_url:
            return {
                "enabled": True,
                "available": False,
                "status": "AI Temporarily Unavailable",
                "configured_model": settings.AI_MODEL,
                "active_model": None,
                "served_models": [],
                "latency_ms": 0,
                "queue_depth": self._active_queue_depth,
                "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                "detail": "AI_BASE_URL is not configured.",
            }

        now = time.monotonic()
        cache_ttl = max(1, int(settings.AI_HEALTH_CHECK_CACHE_SECONDS or 15))
        if not force and self._health_cache and (now - self._health_cache_ts) < cache_ttl:
            return {**self._health_cache, "queue_depth": self._active_queue_depth}

        t0 = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=min(10.0, float(settings.AI_REQUEST_TIMEOUT))) as client:
                resp = await client.get(f"{base_url}/models", headers=self._headers())
            latency_ms = int((time.monotonic() - t0) * 1000)
            if resp.status_code == 401 or resp.status_code == 403:
                result = {
                    "enabled": True,
                    "available": False,
                    "status": "AI Temporarily Unavailable",
                    "configured_model": settings.AI_MODEL,
                    "active_model": None,
                    "served_models": [],
                    "latency_ms": latency_ms,
                    "queue_depth": self._active_queue_depth,
                    "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                    "detail": f"AI engine authentication error (HTTP {resp.status_code}).",
                }
            elif resp.status_code >= 400:
                result = {
                    "enabled": True,
                    "available": False,
                    "status": "AI Temporarily Unavailable",
                    "configured_model": settings.AI_MODEL,
                    "active_model": None,
                    "served_models": [],
                    "latency_ms": latency_ms,
                    "queue_depth": self._active_queue_depth,
                    "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                    "detail": f"AI engine health check returned HTTP {resp.status_code}.",
                }
            else:
                data = resp.json()
                served = [str(m.get("id")) for m in (data.get("data") or []) if m.get("id")]
                active_model = self.resolve_model_name(served)
                model_found = any(
                    settings.AI_MODEL.lower() in m.lower() or m.lower() in settings.AI_MODEL.lower()
                    for m in served
                ) if served else False
                result = {
                    "enabled": True,
                    "available": bool(served),
                    "status": "AI Ready" if served else "AI Temporarily Unavailable",
                    "configured_model": settings.AI_MODEL,
                    "active_model": active_model if served else None,
                    "served_models": served,
                    "model_verified": model_found,
                    "latency_ms": latency_ms,
                    "queue_depth": self._active_queue_depth,
                    "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                    "detail": (
                        "AI Copilot engine is connected and ready."
                        if served
                        else "AI engine responded with no active models."
                    ),
                }
        except Exception as exc:
            latency_ms = int((time.monotonic() - t0) * 1000)
            result = {
                "enabled": True,
                "available": False,
                "status": "AI Temporarily Unavailable",
                "configured_model": settings.AI_MODEL,
                "active_model": None,
                "served_models": [],
                "latency_ms": latency_ms,
                "queue_depth": self._active_queue_depth,
                "max_concurrent_requests": settings.AI_MAX_CONCURRENT_REQUESTS,
                "detail": f"Unable to reach AI engine: {type(exc).__name__}",
            }

        self._health_cache = result
        self._health_cache_ts = time.monotonic()
        return result

    async def complete(
        self,
        messages: List[Dict[str, Any]],
        user_id: str,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
        request_id: Optional[str] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        settings = get_settings()
        if not settings.AI_ENABLED:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="AI Copilot is disabled.")
        base_url = (settings.AI_BASE_URL or "").strip().rstrip("/")
        if not base_url:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="AI_BASE_URL is not configured. Configure your AI inference endpoint first.",
            )

        req_id = request_id or f"aireq_{uuid.uuid4().hex[:12]}"
        cancel_ev = self.register_request(req_id, user_id)
        health = await self.check_health()
        model_name = health.get("active_model") or settings.AI_MODEL

        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": messages,
            "temperature": settings.AI_TEMPERATURE if temperature is None else temperature,
            "max_tokens": max_tokens or settings.AI_MAX_OUTPUT_TOKENS,
            "stream": False,
        }
        if tools:
            payload["tools"] = tools

        prompt_text = "\n".join(str(m.get("content") or "") for m in messages)
        est_prompt_tokens = estimate_tokens(prompt_text)

        self._active_queue_depth += 1
        t0 = time.monotonic()
        try:
            async with self._get_user_semaphore(user_id):
                async with self._get_global_semaphore():
                    if cancel_ev.is_set():
                        raise AICancellationError("Request Cancelled")

                    last_exc: Optional[Exception] = None
                    for attempt in range(2):
                        try:
                            async with httpx.AsyncClient(timeout=float(settings.AI_REQUEST_TIMEOUT)) as client:
                                req_task = asyncio.create_task(
                                    client.post(f"{base_url}/chat/completions", headers=self._headers(), json=payload)
                                )
                                cancel_task = asyncio.create_task(cancel_ev.wait())
                                done, pending = await asyncio.wait(
                                    {req_task, cancel_task}, return_when=asyncio.FIRST_COMPLETED
                                )
                                for p in pending:
                                    p.cancel()
                                if cancel_task in done and cancel_ev.is_set():
                                    raise AICancellationError("Request Cancelled")
                                resp = req_task.result()

                            if resp.status_code in (502, 503) and attempt == 0:
                                await asyncio.sleep(0.6)
                                continue
                            if resp.status_code in (401, 403):
                                raise HTTPException(
                                    status_code=status.HTTP_502_BAD_GATEWAY,
                                    detail="AI engine authentication failed.",
                                )
                            if resp.status_code >= 400:
                                raise HTTPException(
                                    status_code=status.HTTP_502_BAD_GATEWAY,
                                    detail=f"AI inference error (HTTP {resp.status_code}): {resp.text[:300]}",
                                )

                            body = resp.json()
                            choice = (body.get("choices") or [{}])[0]
                            msg = choice.get("message") or {}
                            content = msg.get("content") or ""
                            usage = body.get("usage") or {}
                            prompt_tok = int(usage.get("prompt_tokens") or 0)
                            comp_tok = int(usage.get("completion_tokens") or 0)
                            total_tok = int(usage.get("total_tokens") or 0)
                            usage_source = "actual" if (prompt_tok or comp_tok) else "estimated"
                            if usage_source == "estimated":
                                prompt_tok = est_prompt_tokens
                                comp_tok = estimate_tokens(content)
                                total_tok = prompt_tok + comp_tok

                            return {
                                "request_id": req_id,
                                "content": content,
                                "tool_calls": msg.get("tool_calls") or [],
                                "model": body.get("model") or model_name,
                                "prompt_tokens": prompt_tok,
                                "completion_tokens": comp_tok,
                                "total_tokens": total_tok,
                                "usage_source": usage_source,
                                "latency_ms": int((time.monotonic() - t0) * 1000),
                            }
                        except httpx.TimeoutException as exc:
                            last_exc = exc
                            raise HTTPException(
                                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                                detail="Request Timed Out waiting for AI response.",
                            ) from exc
                        except httpx.RequestError as exc:
                            last_exc = exc
                            if attempt == 0:
                                await asyncio.sleep(0.5)
                                continue
                            raise HTTPException(
                                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                                detail=f"AI Temporarily Unavailable: {type(exc).__name__}",
                            ) from exc
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail=f"AI Temporarily Unavailable: {last_exc}",
                    )
        except AICancellationError:
            raise HTTPException(status_code=499, detail="Request Cancelled")
        finally:
            self._active_queue_depth = max(0, self._active_queue_depth - 1)
            self.unregister_request(req_id)

    async def stream_chat(
        self,
        messages: List[Dict[str, Any]],
        user_id: str,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
        request_id: Optional[str] = None,
    ) -> AsyncIterator[Dict[str, Any]]:
        settings = get_settings()
        req_id = request_id or f"aireq_{uuid.uuid4().hex[:12]}"
        if not settings.AI_ENABLED:
            yield {"type": "error", "code": "ai_disabled", "status": "AI Temporarily Unavailable", "detail": "AI Copilot is disabled."}
            return
        base_url = (settings.AI_BASE_URL or "").strip().rstrip("/")
        if not base_url:
            yield {
                "type": "error",
                "code": "ai_unconfigured",
                "status": "AI Temporarily Unavailable",
                "detail": "AI_BASE_URL is not configured. Configure your AI inference endpoint in backend environment variables.",
            }
            return

        cancel_ev = self.register_request(req_id, user_id)
        health = await self.check_health()
        model_name = health.get("active_model") or settings.AI_MODEL

        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": messages,
            "temperature": settings.AI_TEMPERATURE if temperature is None else temperature,
            "max_tokens": max_tokens or settings.AI_MAX_OUTPUT_TOKENS,
            "stream": True,
            "stream_options": {"include_usage": True},
        }

        prompt_text = "\n".join(str(m.get("content") or "") for m in messages)
        est_prompt_tokens = estimate_tokens(prompt_text)

        self._active_queue_depth += 1
        t0 = time.monotonic()
        yield {"type": "status", "status": "Waiting in Queue", "request_id": req_id, "queue_depth": self._active_queue_depth}

        full_chunks: List[str] = []
        reported_usage: Dict[str, int] = {}
        try:
            async with self._get_user_semaphore(user_id):
                async with self._get_global_semaphore():
                    if cancel_ev.is_set():
                        yield {"type": "cancelled", "request_id": req_id, "status": "Request Cancelled", "content": ""}
                        return

                    yield {"type": "status", "status": "Generating Response", "request_id": req_id, "model": model_name}

                    timeout = httpx.Timeout(float(settings.AI_REQUEST_TIMEOUT), connect=12.0)
                    async with httpx.AsyncClient(timeout=timeout) as client:
                        async with client.stream(
                            "POST",
                            f"{base_url}/chat/completions",
                            headers=self._headers(),
                            json=payload,
                        ) as resp:
                            if resp.status_code >= 400:
                                err_body = (await resp.aread()).decode("utf-8", errors="replace")
                                yield {
                                    "type": "error",
                                    "code": f"ai_http_{resp.status_code}",
                                    "status": "AI Temporarily Unavailable",
                                    "detail": f"AI inference error (HTTP {resp.status_code}): {err_body[:250]}",
                                }
                                return

                            async for line in resp.aiter_lines():
                                if cancel_ev.is_set():
                                    partial = "".join(full_chunks)
                                    yield {
                                        "type": "cancelled",
                                        "request_id": req_id,
                                        "status": "Request Cancelled",
                                        "content": partial,
                                        "model": model_name,
                                        "prompt_tokens": est_prompt_tokens,
                                        "completion_tokens": estimate_tokens(partial),
                                        "total_tokens": est_prompt_tokens + estimate_tokens(partial),
                                        "usage_source": "estimated",
                                        "latency_ms": int((time.monotonic() - t0) * 1000),
                                    }
                                    return

                                cleaned = line.strip()
                                if not cleaned or not cleaned.startswith("data:"):
                                    continue
                                data_str = cleaned[5:].strip()
                                if data_str == "[DONE]":
                                    break
                                try:
                                    chunk = json.loads(data_str)
                                except json.JSONDecodeError:
                                    continue

                                if isinstance(chunk.get("usage"), dict) and chunk["usage"]:
                                    reported_usage = {
                                        "prompt_tokens": int(chunk["usage"].get("prompt_tokens") or 0),
                                        "completion_tokens": int(chunk["usage"].get("completion_tokens") or 0),
                                        "total_tokens": int(chunk["usage"].get("total_tokens") or 0),
                                    }
                                if chunk.get("model"):
                                    model_name = str(chunk["model"])

                                choices = chunk.get("choices") or []
                                if choices:
                                    delta = (choices[0].get("delta") or {}).get("content")
                                    if delta:
                                        full_chunks.append(delta)
                                        yield {"type": "delta", "content": delta}

            full_text = "".join(full_chunks)
            usage_source = "actual" if reported_usage.get("total_tokens") else "estimated"
            p_tok = reported_usage.get("prompt_tokens") or est_prompt_tokens
            c_tok = reported_usage.get("completion_tokens") or estimate_tokens(full_text)
            t_tok = reported_usage.get("total_tokens") or (p_tok + c_tok)
            yield {
                "type": "done",
                "request_id": req_id,
                "status": "AI Ready",
                "content": full_text,
                "model": model_name,
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "total_tokens": t_tok,
                "usage_source": usage_source,
                "latency_ms": int((time.monotonic() - t0) * 1000),
            }
        except httpx.TimeoutException:
            yield {
                "type": "error",
                "code": "timeout",
                "status": "Request Timed Out",
                "detail": "Request Timed Out while waiting for AI response.",
                "latency_ms": int((time.monotonic() - t0) * 1000),
            }
        except httpx.RequestError as exc:
            yield {
                "type": "error",
                "code": "connection_error",
                "status": "AI Temporarily Unavailable",
                "detail": f"Unable to connect to AI engine: {type(exc).__name__}",
                "latency_ms": int((time.monotonic() - t0) * 1000),
            }
        finally:
            self._active_queue_depth = max(0, self._active_queue_depth - 1)
            self.unregister_request(req_id)


vllm_client = VLLMClient()
