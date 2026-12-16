const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'PRIVATE_KEY', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'ANTHROPIC_KEY', regex: /\bsk-ant-[a-zA-Z0-9_-]{20,}\b/g },
  { name: 'OPENAI_KEY', regex: /\bsk-(?:proj-|svcacct-)?[a-zA-Z0-9_-]{20,}\b/g },
  { name: 'GITHUB_TOKEN', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{20,}\b/g },
  { name: 'GITHUB_PAT', regex: /\bgithub_pat_[a-zA-Z0-9_]{20,}\b/g },
  { name: 'GOOGLE_API_KEY', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'AWS_ACCESS_KEY', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'STRIPE_KEY', regex: /\b(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{16,}\b/g },
  { name: 'SLACK_TOKEN', regex: /\bxox[baprs]-[0-9a-zA-Z-]{10,}\b/g },
  { name: 'BEARER_JWT', regex: /\bBearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g },
];

export interface RedactionResult {
  text: string;
  count: number;
}

export function redactSecretsInText(input: string): RedactionResult {
  if (!input) return { text: input, count: 0 };
  let text = input;
  let count = 0;

  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    text = text.replace(regex, () => {
      count += 1;
      return `[REDACTED:${name}]`;
    });
  }

  return { text, count };
}
