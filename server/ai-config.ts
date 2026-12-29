import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type AIProvider = "local" | "openai" | "gemini";
export type CloudProvider = "openai" | "gemini";

export const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";
export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

export const DEFAULT_ENV_PATH = resolve(process.cwd(), ".env");

const MANAGED_KEYS = new Set([
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "SMARTBIZ_AI_DEFAULT_PROVIDER",
]);

export function maskKey(key?: string): string | null {
  if (!key) return null;
  const trimmed = key.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return "••••" + trimmed.slice(-2);
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function sanitizeEnvValue(value: string, label: string): string {
  const cleaned = value.trim();
  if (/[\r\n\0]/.test(cleaned))
    throw Error(`${label} must be a single line with no control characters`);
  if (/["'`]/.test(cleaned))
    throw Error(`${label} contains unsupported quote characters`);
  return cleaned;
}

export function resolveEnvKey(name: string): string | undefined {
  const val = process.env[name]?.trim();
  return val ? val : undefined;
}

export function getProviderCredentials(provider: CloudProvider): {
  key?: string;
  model: string;
} {
  if (provider === "openai") {
    return {
      key: resolveEnvKey("OPENAI_API_KEY"),
      model: resolveEnvKey("OPENAI_MODEL") ?? DEFAULT_OPENAI_MODEL,
    };
  }
  return {
    key: resolveEnvKey("GEMINI_API_KEY"),
    model: resolveEnvKey("GEMINI_MODEL") ?? DEFAULT_GEMINI_MODEL,
  };
}

export function getDefaultProvider(): AIProvider {
  const saved = resolveEnvKey("SMARTBIZ_AI_DEFAULT_PROVIDER");
  if (saved === "openai" && getProviderCredentials("openai").key)
    return "openai";
  if (saved === "gemini" && getProviderCredentials("gemini").key)
    return "gemini";
  return "local";
}

export function getAIConfigStatus() {
  const openaiKey = resolveEnvKey("OPENAI_API_KEY");
  const geminiKey = resolveEnvKey("GEMINI_API_KEY");
  const openaiModel = resolveEnvKey("OPENAI_MODEL") ?? DEFAULT_OPENAI_MODEL;
  const geminiModel = resolveEnvKey("GEMINI_MODEL") ?? DEFAULT_GEMINI_MODEL;
  const defaultProvider = getDefaultProvider();
  return {
    configured: Boolean(openaiKey || geminiKey),
    model:
      defaultProvider === "gemini"
        ? geminiModel
        : openaiKey
          ? openaiModel
          : geminiKey
            ? geminiModel
            : null,
    localAvailable: true,
    defaultProvider,
    openai: {
      configured: Boolean(openaiKey),
      maskedKey: maskKey(openaiKey),
      model: openaiModel,
      suggestedModel: DEFAULT_OPENAI_MODEL,
    },
    gemini: {
      configured: Boolean(geminiKey),
      maskedKey: maskKey(geminiKey),
      model: geminiModel,
      suggestedModel: DEFAULT_GEMINI_MODEL,
    },
  };
}

export type AIConfigUpdate = {
  defaultProvider?: AIProvider;
  openaiApiKey?: string;
  openaiModel?: string;
  clearOpenaiKey?: boolean;
  geminiApiKey?: string;
  geminiModel?: string;
  clearGeminiKey?: boolean;
};

function parseEnvLines(raw: string): { lines: string[]; map: Map<string, number> } {
  const lines = raw ? raw.split(/\r?\n/) : [];
  const map = new Map<string, number>();
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return;
    const key = trimmed.slice(0, eq).trim();
    map.set(key, index);
  });
  return { lines, map };
}

function setEnvEntry(
  parsed: { lines: string[]; map: Map<string, number> },
  key: string,
  value: string | undefined,
) {
  if (!MANAGED_KEYS.has(key)) throw Error(`Unsupported setting: ${key}`);
  const idx = parsed.map.get(key);
  if (value === undefined) {
    if (idx !== undefined) {
      parsed.lines[idx] = "";
      parsed.map.delete(key);
    }
    delete process.env[key];
    return;
  }
  const safe = sanitizeEnvValue(value, key);
  const line = `${key}=${safe}`;
  if (idx !== undefined) parsed.lines[idx] = line;
  else {
    parsed.map.set(key, parsed.lines.length);
    parsed.lines.push(line);
  }
  process.env[key] = safe;
}

export async function saveAIConfig(
  update: AIConfigUpdate,
  envPath = DEFAULT_ENV_PATH,
) {
  let existing = "";
  try {
    existing = await readFile(envPath, "utf8");
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  const parsed = parseEnvLines(existing);

  if (update.clearOpenaiKey) setEnvEntry(parsed, "OPENAI_API_KEY", undefined);
  else if (update.openaiApiKey?.trim()) {
    const key = sanitizeEnvValue(update.openaiApiKey, "OpenAI API key");
    if (key.length < 12)
      throw Error("OpenAI API key looks too short. Paste the full key.");
    setEnvEntry(parsed, "OPENAI_API_KEY", key);
  }

  if (update.openaiModel !== undefined) {
    const model = update.openaiModel.trim();
    if (model) {
      if (!/^[a-zA-Z0-9._:/-]{2,100}$/.test(model))
        throw Error("Enter a valid OpenAI model ID");
      setEnvEntry(parsed, "OPENAI_MODEL", model);
    }
  }

  if (update.clearGeminiKey) setEnvEntry(parsed, "GEMINI_API_KEY", undefined);
  else if (update.geminiApiKey?.trim()) {
    const key = sanitizeEnvValue(update.geminiApiKey, "Gemini API key");
    if (key.length < 12)
      throw Error("Gemini API key looks too short. Paste the full key.");
    setEnvEntry(parsed, "GEMINI_API_KEY", key);
  }

  if (update.geminiModel !== undefined) {
    const model = update.geminiModel.trim();
    if (model) {
      if (!/^[a-zA-Z0-9._:/-]{2,100}$/.test(model))
        throw Error("Enter a valid Gemini model ID");
      setEnvEntry(parsed, "GEMINI_MODEL", model);
    }
  }

  if (update.defaultProvider !== undefined) {
    setEnvEntry(
      parsed,
      "SMARTBIZ_AI_DEFAULT_PROVIDER",
      update.defaultProvider,
    );
  }

  const output = parsed.lines
    .filter((line, idx, arr) => {
      if (line !== "") return true;
      return idx > 0 && arr[idx - 1] !== "";
    })
    .join("\n")
    .trimEnd();
  await mkdir(dirname(envPath), { recursive: true });
  const tmpPath = `${envPath}.tmp`;
  await writeFile(tmpPath, output ? output + "\n" : "", { mode: 0o600 });
  await rename(tmpPath, envPath);

  return getAIConfigStatus();
}
