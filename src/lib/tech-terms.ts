// Technology vocabulary shared by evidence extraction, requirement matching,
// and fact validation. Each canonical name lists its aliases; matching is on
// token boundaries so "Go" in "go-to-market" or "React" in "reaction" is not a hit.

type Term = { name: string; aliases: string[]; caseSensitive?: boolean };

const TERMS: Term[] = [
  { name: "Python", aliases: ["python"] },
  { name: "Java", aliases: ["java"] },
  { name: "Go", aliases: ["golang", "Go"], caseSensitive: true },
  { name: "C#", aliases: ["c#", "csharp"] },
  { name: ".NET", aliases: [".net", "dotnet", "asp.net", ".net core"] },
  { name: "C++", aliases: ["c++", "cpp"] },
  { name: "Rust", aliases: ["Rust"], caseSensitive: true },
  { name: "Kotlin", aliases: ["kotlin"] },
  { name: "Swift", aliases: ["Swift"], caseSensitive: true },
  { name: "Scala", aliases: ["scala"] },
  { name: "Ruby", aliases: ["Ruby"], caseSensitive: true },
  { name: "PHP", aliases: ["php"] },
  { name: "TypeScript", aliases: ["typescript"] },
  { name: "JavaScript", aliases: ["javascript", "js", "ecmascript"] },
  { name: "Node.js", aliases: ["node.js", "nodejs", "Node"], caseSensitive: true },
  { name: "React", aliases: ["React", "react.js", "reactjs"], caseSensitive: true },
  { name: "Next.js", aliases: ["next.js", "nextjs"] },
  { name: "Angular", aliases: ["Angular"], caseSensitive: true },
  { name: "Vue", aliases: ["vue", "vue.js"] },
  { name: "Express", aliases: ["Express", "express.js"], caseSensitive: true },
  { name: "Django", aliases: ["django"] },
  { name: "Flask", aliases: ["flask"] },
  { name: "FastAPI", aliases: ["fastapi"] },
  { name: "Spring", aliases: ["Spring Boot", "Spring"], caseSensitive: true },
  { name: "SQL", aliases: ["sql"] },
  { name: "PostgreSQL", aliases: ["postgresql", "postgres"] },
  { name: "MySQL", aliases: ["mysql"] },
  { name: "SQL Server", aliases: ["sql server", "mssql"] },
  { name: "MongoDB", aliases: ["mongodb", "mongo"] },
  { name: "Redis", aliases: ["redis"] },
  { name: "Cassandra", aliases: ["cassandra"] },
  { name: "DynamoDB", aliases: ["dynamodb"] },
  { name: "Cosmos DB", aliases: ["cosmos db", "cosmosdb"] },
  { name: "Elasticsearch", aliases: ["elasticsearch", "opensearch"] },
  { name: "Kafka", aliases: ["kafka"] },
  { name: "RabbitMQ", aliases: ["rabbitmq"] },
  { name: "gRPC", aliases: ["grpc"] },
  { name: "REST", aliases: ["REST", "RESTful", "REST API", "REST APIs"], caseSensitive: true },
  { name: "GraphQL", aliases: ["graphql"] },
  { name: "AWS", aliases: ["aws", "amazon web services"] },
  { name: "Azure", aliases: ["azure", "microsoft azure"] },
  { name: "GCP", aliases: ["gcp", "google cloud", "google cloud platform"] },
  { name: "Docker", aliases: ["docker"] },
  { name: "Kubernetes", aliases: ["kubernetes", "k8s", "aks", "eks", "gke"] },
  { name: "Terraform", aliases: ["terraform"] },
  { name: "Ansible", aliases: ["ansible"] },
  { name: "Linux", aliases: ["linux", "unix"] },
  { name: "Git", aliases: ["git"] },
  { name: "CI/CD", aliases: ["ci/cd", "continuous integration", "continuous delivery", "continuous deployment"] },
  { name: "GitHub Actions", aliases: ["github actions"] },
  { name: "Azure DevOps", aliases: ["azure devops", "azure pipelines"] },
  { name: "Jenkins", aliases: ["jenkins"] },
  { name: "Prometheus", aliases: ["prometheus"] },
  { name: "Grafana", aliases: ["grafana"] },
  { name: "OpenTelemetry", aliases: ["opentelemetry", "otel"] },
  { name: "Spark", aliases: ["Spark", "PySpark", "Apache Spark"], caseSensitive: true },
  { name: "Airflow", aliases: ["airflow"] },
  { name: "PyTorch", aliases: ["pytorch"] },
  { name: "TensorFlow", aliases: ["tensorflow"] },
  { name: "Microservices", aliases: ["microservices", "microservice"] },
  { name: "Distributed systems", aliases: ["distributed systems", "distributed system"] },
  { name: "PowerShell", aliases: ["powershell"] },
  { name: "Bash", aliases: ["bash", "shell scripting"] },
];

const COMPILED = TERMS.map((term) => ({
  name: term.name,
  patterns: term.aliases.map((alias) => {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Token boundary that tolerates symbols such as "#", "+", and ".".
    const pattern = `(?<![A-Za-z0-9+#.])${escaped}(?![A-Za-z0-9+#])`;
    // Case-sensitive terms keep the capitalized alias exact ("Go", "Spring")
    // so ordinary words ("go live", "spring 2027") do not match.
    return new RegExp(pattern, term.caseSensitive && /[A-Z]/.test(alias) ? "g" : "gi");
  }),
}));

/** Canonical technology names mentioned in `text`. */
export function findTechnologies(text: string) {
  const found = new Set<string>();
  for (const term of COMPILED) {
    for (const pattern of term.patterns) {
      pattern.lastIndex = 0;
      const match = pattern.exec(text);
      if (!match) continue;
      // "Go" must look like the language, not the verb ("go live", "Go to").
      const after = text.slice(match.index + match[0].length);
      if (term.name === "Go" && match[0] === "Go" && /^\s+(to|live|beyond|forward|ahead)\b/.test(after)) continue;
      if (term.name === "Spring" && /^\s*'?\d{2,4}\b/.test(after)) continue;
      found.add(term.name);
      break;
    }
  }
  return [...found];
}

/** The alias actually used in `text` for a canonical name, if any. */
export function aliasUsed(text: string, canonical: string) {
  const term = COMPILED.find((entry) => entry.name === canonical);
  for (const pattern of term?.patterns ?? []) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (match) return { alias: match[0], index: match.index };
  }
  return null;
}

/**
 * Quantities that read as accomplishments: percentages, multipliers, money,
 * latency, counts with units, and large numbers.
 */
export function findMetrics(text: string) {
  const pattern =
    /(?:\$\s?\d[\d,.]*\s?(?:[kmb]|million|billion|thousand)?\b)|(?:\b\d[\d,.]*\s?(?:%|percent\b|x\b|×|ms\b|s\b|seconds\b|minutes\b|hours\b|days\b|tb\b|gb\b|mb\b|k\b|m\b|\+))|(?:\b\d{1,3}(?:,\d{3})+\b)|(?:\b\d+\s+(?:users|customers|requests|services|engineers|teams|repos|repositories|clusters|nodes|pipelines|tickets|incidents|deployments|endpoints|apis|students|members|projects|countries|regions)\b)/gi;
  return [...new Set([...text.matchAll(pattern)].map((match) => normalizeMetric(match[0])))];
}

export function normalizeMetric(value: string) {
  return value
    .toLowerCase()
    .replace(/percent/, "%")
    .replace(/×/, "x")
    .replace(/\s+/g, "")
    .replace(/,/g, "");
}

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec";
// Calendar order for numbering; "sept" is matched above but numbered as "sep".
const MONTH_ORDER = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Month-year and year mentions, normalized to `YYYY-MM` or `YYYY`. */
export function findDates(text: string) {
  const dates = new Set<string>();
  const monthYear = new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+(\\d{4})\\b`, "gi");
  const covered: Array<[number, number]> = [];
  for (const match of text.matchAll(monthYear)) {
    const month = MONTH_ORDER.indexOf(match[1].toLowerCase().slice(0, 3)) + 1;
    dates.add(`${match[2]}-${String(month).padStart(2, "0")}`);
    covered.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }
  for (const match of text.matchAll(/\b(19|20)\d{2}\b/g)) {
    const index = match.index ?? 0;
    if (covered.some(([start, end]) => index >= start && index < end)) continue;
    dates.add(match[0]);
  }
  return [...dates];
}
