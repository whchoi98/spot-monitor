import type { FastifyInstance } from 'fastify';
import { AuthError, sameText } from '../auth.js';
import type { Auth, AuthErrorCode } from '../auth.js';
import { LOGIN_COOKIE, clearLoginCookie, clearSessionCookie, setLoginCookie, setSessionCookie } from '../plugins/session.js';

// The page is shown before the app has loaded, so the server cannot know the language the user
// chose there. It shows both.
const REASONS: Record<AuthErrorCode, { ko: string; en: string; status: 400 | 502 }> = {
  login_expired: { ko: '로그인 시도가 없거나 시작한 지 10분이 지났습니다.', en: 'The sign-in attempt is missing or older than 10 minutes.', status: 400 },
  state_mismatch: { ko: '응답이 이 브라우저에서 시작한 로그인 요청과 맞지 않습니다.', en: 'The response does not match the sign-in request this browser started.', status: 400 },
  login_denied: { ko: '로그인 페이지가 오류를 반환했습니다.', en: 'The sign-in page returned an error.', status: 400 },
  missing_code: { ko: '응답에 인가 코드가 없습니다.', en: 'The response has no authorization code.', status: 400 },
  token_exchange_failed: { ko: '로그인 서비스에서 토큰을 받지 못했습니다.', en: 'The token could not be obtained from the sign-in service.', status: 502 },
  invalid_id_token: { ko: '받은 토큰을 확인하지 못했습니다.', en: 'The token that came back could not be verified.', status: 502 },
};

const STYLE =
  'body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#16191f;background:#fff}' +
  'main{max-width:40rem;margin:0 auto;padding:4rem 1.5rem}h1{font-size:1.25rem;margin:0 0 1.5rem}p{margin:0 0 1rem}a{color:#0972d3}' +
  '@media (prefers-color-scheme:dark){body{color:#e9ebed;background:#0f1b2a}a{color:#89bdee}}';

function errorPage(code: AuthErrorCode): string {
  const reason = REASONS[code];
  return (
    `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>Spot Monitor</title><style>${STYLE}</style></head><body><main><h1>Spot Monitor</h1>` +
    `<p lang="ko">로그인을 마치지 못했습니다. ${reason.ko} <a href="/auth/login">다시 로그인</a></p>` +
    `<p lang="en">Sign-in did not finish. ${reason.en} <a href="/auth/login">Sign in again</a></p>` +
    `</main></body></html>`
  );
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** /auth/login, /auth/callback and /auth/logout. With devAuth there is no hosted UI and all three go to '/'. */
export function registerAuthRoutes(app: FastifyInstance, o: { auth: Auth; devAuth: boolean }): void {
  const { auth, devAuth } = o;

  app.get('/auth/login', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    if (devAuth) return reply.redirect('/');
    const attempt = auth.startLogin();
    setLoginCookie(reply, attempt.cookie);
    return reply.redirect(auth.loginUrl(attempt.state, attempt.challenge));
  });

  app.get('/auth/callback', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (devAuth) return reply.redirect('/');
    const query = request.query as Record<string, unknown>;
    try {
      const login = auth.loginFromCookie(request.cookies[LOGIN_COOKIE]);
      if (!login) throw new AuthError('login_expired');
      if (!sameText(text(query['state']), login.state)) throw new AuthError('state_mismatch');
      if (text(query['error'])) throw new AuthError('login_denied');
      const code = text(query['code']);
      if (!code) throw new AuthError('missing_code');
      const user = await auth.exchange(code, login.verifier);
      setSessionCookie(reply, auth.sessionCookie(user));
      clearLoginCookie(reply);
      return reply.redirect('/');
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      request.log.warn({ code: err.code, detail: err.message }, 'login failed');
      // a failed attempt is removed, so the next one starts clean
      clearLoginCookie(reply);
      return reply.code(REASONS[err.code].status).type('text/html; charset=utf-8').send(errorPage(err.code));
    }
  });

  app.get('/auth/logout', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    clearSessionCookie(reply);
    return reply.redirect(devAuth ? '/' : auth.logoutUrl());
  });
}
