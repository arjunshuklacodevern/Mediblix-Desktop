import api from "./api";

// Local vision extraction can take a minute on first load, so parsing gets a
// generous timeout. Provider selection and health have their own short budgets.
const PARSE_TIMEOUT_MS = 5 * 60 * 1000;
const STATUS_TIMEOUT_MS = 15000;

const emitProviderEvent = (response) => {
  if (typeof window === "undefined") return;
  const provider = response.headers?.["x-mediblix-ai-provider"];
  if (!provider) return;

  window.dispatchEvent(
    new CustomEvent("Mediblix:ai_provider", {
      detail: {
        provider,
        model: response.headers["x-mediblix-ai-model"] || null,
        fallback: response.headers["x-mediblix-ai-fallback"] || null,
      },
    })
  );
};

const parseInvoice = async (fileDataOrPayload, mimeType) => {
  const body = typeof fileDataOrPayload === "object" && fileDataOrPayload.files
    ? { files: fileDataOrPayload.files }
    : { fileData: fileDataOrPayload, mimeType };
  const response = await api.post("/ai/parse-invoice", body, { timeout: PARSE_TIMEOUT_MS });
  emitProviderEvent(response);
  return response.data;
};

const parseBill = async (fileDataOrPayload, mimeType) => {
  const body = typeof fileDataOrPayload === "object" && fileDataOrPayload.files
    ? { files: fileDataOrPayload.files }
    : { fileData: fileDataOrPayload, mimeType };
  const response = await api.post("/ai/parse-bill", body, { timeout: PARSE_TIMEOUT_MS });
  emitProviderEvent(response);
  return response.data;
};

/**
 * Reports which AI providers are usable right now.
 * `probe: true` additionally runs one local token to prove inference works.
 */
const getAIStatus = async ({ probe = false } = {}) => {
  const response = await api.get("/ai/status", {
    params: probe ? { probe: 1 } : {},
    timeout: probe ? 120000 : STATUS_TIMEOUT_MS,
  });
  return response.data;
};

export default {
  parseInvoice,
  parseBill,
  getAIStatus,
};
