from typing import Optional
from xml.sax.saxutils import escape as xml_escape


def generate_single_branch_job_xml(
    repo_url: str,
    branch: str,
    credentials_id: str,
    jenkinsfile_path: str = "Jenkinsfile",
    description: str = "",
) -> str:
    clean_branch = branch.strip() or "main"
    branch_spec = f"*/{clean_branch}" if not clean_branch.startswith("*/") else clean_branch
    safe_desc = xml_escape(description or f"Managed CI/CD pipeline for {repo_url} ({clean_branch})")
    safe_url = xml_escape(repo_url.strip())
    safe_cred = xml_escape(credentials_id.strip())
    safe_spec = xml_escape(branch_spec)
    clean_script = (jenkinsfile_path or "Jenkinsfile").strip().replace("\\", "/")
    while clean_script.startswith("./"):
        clean_script = clean_script[2:]
    clean_script = clean_script.lstrip("/") or "Jenkinsfile"
    safe_script = xml_escape(clean_script)

    return f"""<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <actions/>
  <description>{safe_desc}</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <com.coravy.hudson.plugins.github.GithubProjectProperty plugin="github">
      <projectUrl>{safe_url}</projectUrl>
      <displayName></displayName>
    </com.coravy.hudson.plugins.github.GithubProjectProperty>
    <org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>
      <triggers>
        <com.cloudbees.jenkins.GitHubPushTrigger plugin="github">
          <spec></spec>
        </com.cloudbees.jenkins.GitHubPushTrigger>
      </triggers>
    </org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.git.GitSCM" plugin="git">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>{safe_url}</url>
          <credentialsId>{safe_cred}</credentialsId>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>{safe_spec}</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
      <submoduleCfg class="empty-list"/>
      <extensions/>
    </scm>
    <scriptPath>{safe_script}</scriptPath>
    <lightweight>true</lightweight>
  </definition>
  <triggers/>
  <disabled>false</disabled>
</flow-definition>
"""


def generate_multibranch_job_xml(
    owner: str,
    repo: str,
    credentials_id: str,
    jenkinsfile_path: str = "Jenkinsfile",
    include_pattern: str = "*",
    exclude_pattern: str = "",
    description: str = "",
) -> str:
    safe_desc = xml_escape(description or f"Managed Multibranch CI/CD pipeline for {owner}/{repo}")
    safe_owner = xml_escape(owner.strip())
    safe_repo = xml_escape(repo.strip())
    safe_cred = xml_escape(credentials_id.strip())
    clean_script = (jenkinsfile_path or "Jenkinsfile").strip().replace("\\", "/")
    while clean_script.startswith("./"):
        clean_script = clean_script[2:]
    clean_script = clean_script.lstrip("/") or "Jenkinsfile"
    safe_script = xml_escape(clean_script)
    safe_includes = xml_escape(include_pattern.strip() or "*")
    safe_excludes = xml_escape(exclude_pattern.strip())

    return f"""<?xml version='1.1' encoding='UTF-8'?>
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch">
  <actions/>
  <description>{safe_desc}</description>
  <properties/>
  <folderViews class="jenkins.branch.MultiBranchProjectViewHolder" plugin="branch-api">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </folderViews>
  <healthMetrics/>
  <icon class="jenkins.branch.MetadataActionFolderIcon" plugin="branch-api">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </icon>
  <orphanedItemStrategy class="com.cloudbees.hudson.plugins.folder.computed.DefaultOrphanedItemStrategy" plugin="cloudbees-folder">
    <pruneDeadBranches>true</pruneDeadBranches>
    <daysToKeep>14</daysToKeep>
    <numToKeep>25</numToKeep>
    <abortBuilds>false</abortBuilds>
  </orphanedItemStrategy>
  <triggers/>
  <disabled>false</disabled>
  <sources class="jenkins.branch.MultiBranchProject$BranchSourceList" plugin="branch-api">
    <data>
      <jenkins.branch.BranchSource>
        <source class="org.jenkinsci.plugins.github_branch_source.GitHubSCMSource" plugin="github-branch-source">
          <id>{safe_owner}-{safe_repo}</id>
          <credentialsId>{safe_cred}</credentialsId>
          <repoOwner>{safe_owner}</repoOwner>
          <repository>{safe_repo}</repository>
          <traits>
            <org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait>
              <strategyId>1</strategyId>
            </org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait>
            <org.jenkinsci.plugins.github__branch__source.OriginPullRequestDiscoveryTrait>
              <strategyId>1</strategyId>
            </org.jenkinsci.plugins.github__branch__source.OriginPullRequestDiscoveryTrait>
            <jenkins.scm.impl.trait.WildcardSCMHeadFilterTrait plugin="scm-api">
              <includes>{safe_includes}</includes>
              <excludes>{safe_excludes}</excludes>
            </jenkins.scm.impl.trait.WildcardSCMHeadFilterTrait>
          </traits>
        </source>
        <strategy class="jenkins.branch.DefaultBranchPropertyStrategy">
          <properties class="empty-list"/>
        </strategy>
      </jenkins.branch.BranchSource>
    </data>
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
    <scriptPath>{safe_script}</scriptPath>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>
"""
