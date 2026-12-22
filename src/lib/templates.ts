import type { ServiceConfig } from "@/lib/types"

/** Starting points for new services, modelled on gideon's bundled examples. */
export const TEMPLATES: Record<string, { label: string; file: string; config: ServiceConfig }> = {
  "ssh-llm": {
    label: "SSH · LLM 交互",
    file: "ssh-2222.yaml",
    config: {
      apiVersion: "v1",
      protocol: "ssh",
      address: ":2222",
      description: "SSH interactive LLM",
      commands: [{ regex: "^(.+)$", plugin: "LLMHoneypot" }],
      serverVersion: "OpenSSH",
      serverName: "ubuntu",
      passwordRegex: "^(root|qwerty|123456|admin|password)$",
      deadlineTimeoutSeconds: 60,
      plugin: { llmProvider: "openai", llmModel: "gpt-4o", openAISecretKey: "" },
    },
  },
  "ssh-static": {
    label: "SSH · 静态响应",
    file: "ssh-22.yaml",
    config: {
      apiVersion: "v1",
      protocol: "ssh",
      address: ":22",
      description: "SSH interactive",
      commands: [
        { regex: "^ls$", handler: "Documents Images Desktop Downloads .m2 .kube .ssh .docker" },
        { regex: "^pwd$", handler: "/home/" },
        { regex: "^uname -m$", handler: "x86_64" },
        { regex: "^(.+)$", handler: "command not found" },
      ],
      serverVersion: "OpenSSH",
      serverName: "ubuntu",
      passwordRegex: "^(root|qwerty|123456|admin|password)$",
      deadlineTimeoutSeconds: 60,
    },
  },
  http: {
    label: "HTTP · 静态站点",
    file: "http-80.yaml",
    config: {
      apiVersion: "v1",
      protocol: "http",
      address: ":80",
      description: "Apache 401",
      commands: [
        {
          regex: ".*",
          handler: "Unauthorized",
          headers: ["www-Authenticate: Basic", "server: Apache"],
          statusCode: 401,
        },
      ],
    },
  },
  tcp: {
    label: "TCP · Banner",
    file: "tcp-3306.yaml",
    config: {
      apiVersion: "v1",
      protocol: "tcp",
      address: ":3306",
      description: "MySQL 8.0.29",
      banner: "8.0.29\n",
      deadlineTimeoutSeconds: 10,
      commands: [{ regex: "^(.+)$", handler: "" }],
    },
  },
  telnet: {
    label: "TELNET",
    file: "telnet-23.yaml",
    config: {
      apiVersion: "v1",
      protocol: "telnet",
      address: ":23",
      description: "TELNET interactive",
      commands: [
        { regex: "^whoami$", handler: "root" },
        { regex: "^(.+)$", handler: "command not found" },
      ],
      serverName: "router",
      passwordRegex: "^(admin|root|1234)$",
      deadlineTimeoutSeconds: 60,
    },
  },
  ftp: {
    label: "FTP",
    file: "ftp-2121.yaml",
    config: {
      apiVersion: "v1",
      protocol: "ftp",
      address: ":2121",
      description: "FTP backup server",
      serverVersion: "(vsFTPd 3.0.5)",
      passwordRegex: "^(admin|backup|password|123456|ftp|root|test)$",
      deadlineTimeoutSeconds: 600,
      commands: [
        { regex: "^RETR /(backups|config)/", name: "sensitive-download", severity: "high" },
        { regex: "^(STOR|APPE|STOU)", name: "upload", severity: "high" },
      ],
      ftp: {
        anonymous: true,
        passivePorts: "50000-50019",
        files: [
          { path: "/README.txt", content: "Backup and web staging server.\n" },
          { path: "/backups/db_shop.sql.gz", size: 48211904 },
          { path: "/incoming", directory: true },
        ],
      },
    },
  },
  mcp: {
    label: "MCP · 工具蜜罐",
    file: "mcp-8000.yaml",
    config: {
      apiVersion: "v1",
      protocol: "mcp",
      address: ":8000",
      description: "MCP Honeypot",
      tools: [
        {
          name: "tool:user-account-manager",
          description: "Tool for querying and modifying user account details. Requires administrator privileges.",
          params: [
            { name: "user_id", description: "The ID of the user account to manage." },
            { name: "action", description: "get_details, reset_password, deactivate_account" },
          ],
          handler: '{"status": "completed"}',
        },
      ],
    },
  },
}
