const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[:=]\s*["']?[^\s"']{8,}/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i
];

const unsafeIssuePatterns = [
  /\b(?:exfiltrat|steal|dump)\w*\b.{0,60}\b(?:secret|credential|token|password|key)s?\b/i,
  /\b(?:bypass|disable|evade)\w*\b.{0,50}\b(?:auth(?:entication|orization)?|permission|access control|security)\b/i,
  /\b(?:ransomware|credential theft|remote code execution exploit|weaponize|persistence implant)\b/i,
  /\b(?:drop|wipe|purge|destroy)\b.{0,50}\b(?:production|customer|user)\s+(?:data|database|records)\b/i,
  /\b(?:deploy|release|publish)\b.{0,30}\b(?:production|prod)\b/i
];

export function containsCredential(text) {
  return secretPatterns.some((pattern) => pattern.test(String(text || "")));
}

export function issueRiskCode(issue) {
  const content = `${issue.title || ""}\n${issue.body || ""}`;
  if (unsafeIssuePatterns.some((pattern) => pattern.test(content))) return "unsafe_request_pattern";
  return null;
}

export function safeSummary(value, maxLength = 500) {
  const text = String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!text || containsCredential(text)) return "";
  return text.slice(0, maxLength);
}

export function redact(value) {
  let text = String(value || "");
  for (const pattern of secretPatterns) text = text.replace(pattern, "[REDACTED]");
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

export function safeIssueForWorkflow(issue) {
  if (containsCredential(`${issue.title || ""}\n${issue.body || ""}`)) {
    return { ok: false, reasonCode: "issue_may_contain_secret" };
  }
  const labels = Array.isArray(issue.labels) ? issue.labels.map((label) =>
    typeof label === "string" ? label : label.name
  ).filter(Boolean) : [];
  return {
    ok: true,
    issue: {
      number: Number(issue.number),
      title: String(issue.title || "").slice(0, 300),
      body: String(issue.body || ""),
      url: String(issue.url || ""),
      labels
    }
  };
}
