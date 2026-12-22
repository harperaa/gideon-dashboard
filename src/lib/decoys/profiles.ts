/** The profiles of `gideon scaffold` (internal/scaffold/scaffold.go). They share no port. */
export const PROFILES: { name: string; description: string; files: string[] }[] = [
  {
    name: "web-stack",
    description: "HTTP 管理面板、暴露的文件和目录迷宫",
    files: [
      "http-80.yaml",
      "http-8082-phpmyadmin.yaml",
      "http-8083-admin-login.yaml",
      "http-8084-router-login.yaml",
      "http-8089-actuator.yaml",
      "http-8090-exposed-files.yaml",
      "http-8180-tomcat-manager.yaml",
      "http-maze-8888.yaml",
    ],
  },
  {
    name: "database",
    description: "Redis、MySQL、PostgreSQL、SQL Server 和 Memcached",
    files: [
      "tcp-6379-redis.yaml",
      "tcp-3306.yaml",
      "tcp-5432-postgresql.yaml",
      "tcp-1433-mssql.yaml",
      "tcp-11211-memcached.yaml",
    ],
  },
  {
    name: "devops",
    description: "Docker API、Jenkins、Grafana、Kubernetes API 和 Ollama",
    files: [
      "http-2375-docker-api.yaml",
      "http-8080-jenkins.yaml",
      "http-3000-grafana.yaml",
      "http-8001-kubernetes-api.yaml",
      "http-11434-ollama.yaml",
    ],
  },
  {
    name: "enterprise",
    description: "FTP、SMB、LDAP、RDP、VNC、SSH 和 Telnet",
    files: [
      "ftp-2121.yaml",
      "tcp-445-smb.yaml",
      "tcp-389-ldap.yaml",
      "tcp-3389-rdp.yaml",
      "tcp-5900-vnc.yaml",
      "ssh-22.yaml",
      "telnet-23.yaml",
    ],
  },
]
