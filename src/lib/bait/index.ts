import type { BaitTemplate } from "./types"

// gideon's built-in bait templates, bundled only to list and preview them: gideon renders
// its own copy. Each file starts with comment lines naming its path and commit in
// github.com/harperaa/gideon; the rest is the upstream file. They hold no secrets, only
// calls of the functions with which gideon makes fake ones. See lib/decoys/index.ts for
// why this is not `import: "default"`.
const FILES = import.meta.glob<{ default: string }>("./templates/*/*.tmpl", { query: "?raw", eager: true })

const HEADER = /^(?:# (?:Source|Commit): .*\n)+/

// Source: harperaa/gideon internal/bait/templates.go
// Commit: 83528df9d98526728f37a0b7fe9c0c33710d880c
const BUILTIN: [category: string, name: string, file: string, description: string][] = [
  ["credentials-config", "env", ".env", "Environment file of a web application"],
  ["credentials-config", "wp-config", "wp-config.php", "WordPress configuration"],
  ["credentials-config", "aws-credentials", "credentials", "AWS credentials file with two profiles"],
  ["credentials-config", "kubeconfig", "config.yaml", "Kubernetes client configuration"],
  ["credentials-config", "ssh-private-key", "id_rsa", "File with the shape of an SSH private key"],
  ["credentials-config", "docker-config", "config.json", "Docker registry logins"],

  ["databases", "database-dump", "dump.sql", "MySQL dump with users and customers"],
  ["databases", "customers-csv", "customers.csv", "CSV export of customers"],

  ["documents", "passwords", "passwords.txt", "Notes with shared passwords"],
  ["documents", "salaries-csv", "salaries.csv", "Salary list of the HR department"],
  ["documents", "finance-report", "quarterly-report.txt", "Internal quarterly report"],
  ["documents", "employee-directory", "employees.txt", "Names, departments and phone numbers"],

  ["source-devops", "git-config", "config", "Git repository configuration with a token in the URL"],
  ["source-devops", "ci-pipeline", ".gitlab-ci.yml", "CI pipeline with deployment settings"],
  ["source-devops", "dockerfile", "Dockerfile", "Image build of the web application"],
  ["source-devops", "deploy-script", "deploy.sh", "Deployment script"],

  ["logs-backups", "auth-log", "auth.log", "Excerpt of the SSH and sudo log"],
  ["logs-backups", "access-log", "access.log", "Excerpt of a web server log"],
  ["logs-backups", "backup-manifest", "manifest.json", "List of backup archives"],
]

/** The built-in templates by name, in gideon's order. */
export const BAIT_TEMPLATES: ReadonlyMap<string, BaitTemplate> = new Map(
  BUILTIN.map(([category, name, file, description]) => [
    name,
    { name, category, file, description, source: FILES[`./templates/${category}/${name}.tmpl`].default.replace(HEADER, "") },
  ]),
)
