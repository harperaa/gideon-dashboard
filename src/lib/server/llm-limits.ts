import { limiter } from "./guard"

/** Saves, profile changes and activations on the LLM page. */
export const llmWriteLimit = limiter(30)
/** "Test connection": each one is a real model request outside local dev. */
export const llmTestLimit = limiter(10)
