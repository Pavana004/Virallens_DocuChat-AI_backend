# DocuChat backend

## Deployment configuration

Set these backend environment variables in the hosting provider:

- `CORS_ORIGIN`: the deployed frontend origin, for example
  `https://docuchatfrontend-sandy.vercel.app/`. Separate multiple origins with commas.
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `GEMINI_API_KEY`: the
  application credentials.
- Node.js 20: the PDF parser uses a native Linux canvas binary that is bundled
  explicitly for Vercel.

The frontend API base URL must include the `/api` path:

```text
https://virallens-docu-chat-ai-backend.vercel.app/api
```

For example, a Vite frontend uses `VITE_API_URL` with that value. The backend
health endpoint is available at:

```text
https://virallens-docu-chat-ai-backend.vercel.app/api/health
```

After changing environment variables, redeploy the backend and frontend.
