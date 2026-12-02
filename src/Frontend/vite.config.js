import { defineConfig } from 'vite';

function developmentServer() {
  const host = '127.0.0.1';
  const port = 5173;
  const authority = `${host}:${port}`;
  const origin = `http://${authority}`;
  const backendPort = Number(process.env.QUIZ_BACKEND_PORT ?? 8766);
  if (!Number.isInteger(backendPort) || backendPort < 1 || backendPort > 65535) {
    throw new Error('QUIZ_BACKEND_PORT must be a TCP port.');
  }
  const target = `http://${host}:${backendPort}`;
  return {
    host, port, strictPort: true, cors: false,
    proxy: {
      '^/(?:api(?:/|$)|tts$)': {
        target,
        changeOrigin: true,
        bypass: request => request.headers.host === authority ? undefined : false,
        configure(proxy) {
          proxy.on('proxyReq', (forwarded, request) => {
            if (request.headers.origin === origin) forwarded.setHeader('origin', target);
          });
        },
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  esbuild: { jsx: 'automatic' },
  server: command === 'serve' ? developmentServer() : undefined,
}));
