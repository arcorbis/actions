import { ORG } from './table.mjs';

const API = 'https://api.github.com';

const text = new TextEncoder();
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encode = (value) => base64url(text.encode(JSON.stringify(value)));

async function privateKey(pem) {
  if (!pem?.includes('BEGIN PRIVATE KEY')) throw new Error('APP_PRIVATE_KEY is not a PKCS#8 key.');
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

async function appToken(env) {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: env.APP_CLIENT_ID })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await privateKey(env.APP_PRIVATE_KEY), text.encode(data));
  return `${data}.${base64url(new Uint8Array(signature))}`;
}

async function call(path, token, body) {
  const response = await fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'arcorbis-project-board',
      'x-github-api-version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} on ${path}.`);
  return response.json();
}

async function installationToken(env, repositories, permissions) {
  const app = await appToken(env);
  const installation = await call(`/orgs/${ORG}/installation`, app);
  const { token } = await call(`/app/installations/${installation.id}/access_tokens`, app, { repositories, permissions });
  return token;
}

// Returns a GraphQL function bound to a token of these repositories only.
export async function connect(env, repositories, permissions = {}) {
  const token = await installationToken(env, repositories, {
    organization_projects: 'write', issues: 'read', ...permissions,
  });
  return async (query, variables) => {
    const { data, errors } = await call('/graphql', token, { query, variables });
    if (errors?.length) throw new Error(errors.map((error) => error.message).join(' '));
    return data;
  };
}
