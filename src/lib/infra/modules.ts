// The modules of `gideon infra modules --list`.
// Source: harperaa/gideon internal/infra/modules.go
// Commit: a9cb2d295758fec171b99be88296b1e501b18162

export interface InfraModule {
  name: string
  protocol: "http" | "ftp" | "ssh" | "telnet" | "mcp" | "tcp"
  port: number
  description: string
  /** Only http and ftp services can hold bait files and canaries. */
  bait: boolean
  /** Whether the version clients see can be replaced: always, only with a persona, or never. */
  banner: boolean | "persona"
}

/** Services of these modules send no version of their own, so a banner needs a persona. */
const BANNER_NEEDS_PERSONA = new Set(["tomcat-manager", "actuator", "grafana", "kubernetes-api", "ollama", "telnet-iot"])

const LIST: [name: string, protocol: InfraModule["protocol"], port: number, description: string][] = [
  ["wordpress", "http", 80, "WordPress site with login and REST API"],
  ["web-admin", "http", 8083, "Web administration login"],
  ["phpmyadmin", "http", 8082, "phpMyAdmin login"],
  ["router-admin", "http", 8084, "Wireless router administration"],
  ["tomcat-manager", "http", 8180, "Apache Tomcat manager"],
  ["actuator", "http", 8089, "Java service with exposed actuator endpoints"],
  ["exposed-files", "http", 8090, "Web server with exposed configuration files"],
  ["web-maze", "http", 8888, "Endless directory listing"],
  ["jenkins", "http", 8080, "Jenkins login"],
  ["grafana", "http", 3000, "Grafana login"],
  ["docker-api", "http", 2375, "Docker Engine API"],
  ["kubernetes-api", "http", 8001, "Kubernetes API"],
  ["ollama", "http", 11434, "Ollama model server API"],
  ["mcp", "mcp", 8000, "MCP server with bait tools"],
  ["ssh-jumphost", "ssh", 22, "SSH server with a static shell"],
  ["telnet-iot", "telnet", 23, "Telnet login with a static shell"],
  ["ftp-fileserver", "ftp", 2121, "FTP server with a fake file tree"],
  ["smb", "tcp", 445, "Windows file server"],
  ["ldap", "tcp", 389, "Active Directory LDAP"],
  ["rdp", "tcp", 3389, "Windows Remote Desktop"],
  ["vnc", "tcp", 5900, "VNC server with password capture"],
  ["mysql", "tcp", 3306, "MySQL"],
  ["postgres", "tcp", 5432, "PostgreSQL"],
  ["redis", "tcp", 6379, "Redis"],
  ["mssql", "tcp", 1433, "Microsoft SQL Server"],
  ["memcached", "tcp", 11211, "Memcached"],
  ["mqtt", "tcp", 1883, "MQTT broker"],
]

export const INFRA_MODULES: ReadonlyMap<string, InfraModule> = new Map(
  LIST.map(([name, protocol, port, description]) => [
    name,
    {
      name,
      protocol,
      port,
      description,
      bait: protocol === "http" || protocol === "ftp",
      banner: BANNER_NEEDS_PERSONA.has(name) ? "persona" : protocol !== "mcp" && (protocol !== "tcp" || name === "mysql"),
    },
  ]),
)

/** What the FTP module already has in its tree (configurations/services/ftp-2121.yaml); true for directories. */
export const FTP_TREE: ReadonlyMap<string, boolean> = new Map([
  ["/README.txt", false],
  ["/backups/backup.log", false],
  ["/backups/db_shop_2026-03-12.sql.gz", false],
  ["/backups/db_shop_2026-03-13.sql.gz", false],
  ["/backups/db_shop_2026-03-14.sql.gz", false],
  ["/backups/www_2026-03-08.tar.gz", false],
  ["/config/backup.conf", false],
  ["/config/users.csv", false],
  ["/incoming", true],
  ["/www/.htaccess", false],
  ["/www/config.php", false],
  ["/www/images/logo.png", false],
  ["/www/index.html", false],
  ["/www/uploads", true],
])
