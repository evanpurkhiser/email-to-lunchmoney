declare module '*?raw' {
  const content: string;
  export default content;
}

declare module '*.txt' {
  const content: string;
  export default content;
}

declare namespace Cloudflare {
  interface Env {
    INGEST_TOKEN: string;
    OPENAI_API_KEY: string;
    LUNCHMONEY_API_KEY: string;
    TELEGRAM_TOKEN?: string;
    TELEGRAM_CHAT_ID?: string;
    SENTRY_DSN?: string;
  }
}
