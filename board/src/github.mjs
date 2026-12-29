import { ORG } from './table.mjs';

const API = 'https://api.github.com';

const text = new TextEncoder();
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encode = (value) => base64url(text.encode(JSON.stringify(value)));

// The fixed start of a PKCS#8 key for RSA: version 0, then the algorithm rsaEncryption.
const RSA_HEADER = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

// One DER element. A length above 127 is written on 2 bytes, which is enough for a key.
const element = (tag, bytes) => (bytes.length < 128
  ? [tag, bytes.length, ...bytes]
  : [tag, 0x82, bytes.length >> 8, bytes.length & 0xff, ...bytes]);

// GitHub gives a PKCS#1 key. WebCrypto reads PKCS#8 only, which is the same key with a header.
async function privateKey(pem) {
  const der = Array.from(atob((pem ?? '').replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const pkcs8 = pem?.includes('BEGIN RSA PRIVATE KEY') ? element(0x30, [...RSA_HEADER, ...element(0x04, der)]) : der;
  return crypto.subtle.importKey('pkcs8', Uint8Array.from(pkcs8), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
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
