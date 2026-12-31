// SCNet sessions and login: SMS code, account + password (RSA encrypted),
// desktop token, activity API key exchange and silent renewal.

import { constants as cryptoConstants, createPublicKey, publicEncrypt } from "node:crypto";
import { ACX_PATH, AUTH, RSA_PUBLIC_KEY } from "./constants.mjs";
import { acx, isSessionError, mergeCookies, normalizeCookies, postForm, ScnetError } from "./http.mjs";
import { isObject } from "../../shared/util.mjs";

const SERVICE_NOT_OPENED = /尚未开通|not\s*(?:been\s*)?(?:opened|enabled|activated)/i;
const SUCCESS_CODES = new Set(["", "0", "200"]);

let cachedLoginKey = null;
function loginKey() {
  if (!cachedLoginKey) {
    cachedLoginKey = createPublicKey(`-----BEGIN PUBLIC KEY-----\n${RSA_PUBLIC_KEY}\n-----END PUBLIC KEY-----`);
  }
  return cachedLoginKey;
}

function responseCode(res) {
  const raw = res?.json?.code;
  return raw === undefined || raw === null ? "" : String(raw);
}

function responseOk(res) {
  return Boolean(res?.ok) && SUCCESS_CODES.has(responseCode(res));
}

function responseMessage(res, fallback) {
  const body = res?.json;
  const msg = body?.msg ?? body?.message;
  if (typeof msg === "string" && msg.trim()) return msg.trim();
  const text = String(res?.text ?? "").trim();
  return text ? text.slice(0, 120) : fallback;
}

const AUTH_ERROR_HINTS = Object.freeze({
  "1001": "平台内部错误，稍后重试",
  "1003": "请求参数不完整，请检查手机号后重试",
  "1005": "验证码发送过于频繁，请稍后再试",
  "1006": "短信验证码无效或已失效，请重新获取",
  "1013": "平台不支持虚拟号码，请更换手机号",
  "1014": "登录名或密码错误，请核对超算互联网登录名",
  "1015": "令牌无效或已过期，请重新登录",
  "1019": "该账号没有权限登录客户端",
  "1021": "获取次数已达上限，请 5 分钟后重试",
  "1022": "手机号不存在，请确认该号码已注册超算互联网",
  "2022": "一小时内该手机号发送次数已超过限制",
});

function authErrorMessage(prefix, res, fallback) {
  const code = responseCode(res);
  const raw = responseMessage(res, fallback);
  const hint = AUTH_ERROR_HINTS[code];
  return hint ? `${prefix}${raw}（code ${code}）：${hint}` : `${prefix}${raw}`;
}

export function rsaEncryptPassword(password) {
  const plain = Buffer.from(String(password ?? ""), "utf8");
  return publicEncrypt({ key: loginKey(), padding: cryptoConstants.RSA_PKCS1_PADDING }, plain).toString("base64");
}

export function sessionFromLogin(res, body) {
  const data = body?.data ?? {};
  const rawToken = data["X-Jwt-Access-Token"] ?? data.token ?? data.desktopToken;
  const jwt = rawToken === undefined || rawToken === null ? "" : String(rawToken).trim();
  if (!jwt) throw new ScnetError("登录接口返回成功，但没有会话令牌（X-Jwt-Access-Token）", { status: 401, code: "401" });
  const cookies = mergeCookies(normalizeCookies(res?.cookie), res?.cookies);
  return {
    jwt,
    cookies: cookies?.Token ? cookies : mergeCookies(cookies, { Token: jwt }),
    uid: String(data.id ?? data.userId ?? ""),
  };
}

export async function sendSmsCode(phone, { fetchImpl = globalThis.fetch, signal } = {}) {
  const res = await postForm(AUTH.sms, { phoneNum: phone }, { fetchImpl, signal });
  if (!responseOk(res)) {
    throw new ScnetError(authErrorMessage("发送短信验证码失败：", res, "平台没有返回提示信息"), {
      status: res.ok ? 400 : res.status,
      code: responseCode(res),
    });
  }
  return { cookie: String(res.cookie ?? "") };
}

export async function loginBySmsCode(code, cookie, { fetchImpl = globalThis.fetch, signal } = {}) {
  const res = await postForm(
    AUTH.smsLogin,
    { messageCode: code, isSevenDaysValidity: "true" },
    { cookie: cookie ?? "", fetchImpl, signal },
  );
  if (!responseOk(res)) {
    throw new ScnetError(authErrorMessage("短信验证码登录失败：", res, "平台没有返回提示信息"), {
      status: 401,
      code: responseCode(res) || "401",
    });
  }
  return sessionFromLogin(res, res.json ?? {});
}

export async function loginByPasswordAccount(username, password, { fetchImpl = globalThis.fetch, signal } = {}) {
  const passwordCipher = rsaEncryptPassword(password);
  const res = await postForm(
    AUTH.passwordLogin,
    { username, password: passwordCipher, captcha: "", captchaKey: "", encrypted: "true", isSevenDaysValidity: "true" },
    { fetchImpl, signal },
  );
  if (!responseOk(res)) {
    const code = responseCode(res);
    const message =
      code === "1014"
        ? "账号密码登录被拒（1014）：登录名不是手机号，请填超算互联网的账号登录名（如 actdly63ba）；忘记密码可改用「手机号 + 短信验证码」登录。"
        : authErrorMessage("账号密码登录失败：", res, "平台没有返回提示信息");
    throw new ScnetError(message, { status: res.ok ? 401 : res.status, code });
  }
  const login = sessionFromLogin(res, res.json ?? {});
  return { ...login, passwordCipher };
}

export async function loginByDesktopToken(desktopToken, { fetchImpl = globalThis.fetch, signal } = {}) {
  const res = await postForm(AUTH.tokenLogin, { desktopToken, sensors_anon_id: "" }, { fetchImpl, signal });
  if (!responseOk(res)) {
    const code = responseCode(res);
    throw new ScnetError(authErrorMessage("桌面令牌登录失败：", res, "平台没有返回提示信息"), {
      status: code === "1015" ? 401 : res.status,
      code,
    });
  }
  return sessionFromLogin(res, res.json ?? {});
}

export async function loginByPasswordCipher(username, passwordCipher, { fetchImpl = globalThis.fetch, signal } = {}) {
  const res = await postForm(
    AUTH.passwordLogin,
    { username, password: passwordCipher, encrypted: "true", isSevenDaysValidity: "true" },
    { fetchImpl, signal },
  );
  if (!responseOk(res)) {
    throw new ScnetError(authErrorMessage("账号密码登录失败：", res, "平台没有返回提示信息"), {
      status: res.status === 200 ? 401 : res.status,
      code: responseCode(res),
    });
  }
  return sessionFromLogin(res, res.json ?? {});
}

export async function currentUser(cookies, { fetchImpl = globalThis.fetch, signal, jwt } = {}) {
  const result = await acx(cookies, `${ACX_PATH.currentUser}?includeToken=true&refresh=true`, {
    method: "GET",
    fetchImpl,
    signal,
    token: jwt,
  });
  const data = result.data ?? {};
  const refreshed = data.token === undefined || data.token === null ? "" : String(data.token).trim();
  const nextCookies =
    refreshed && !result.cookies?.Token ? mergeCookies(result.cookies, { Token: refreshed }) : result.cookies;
  const rawId = data.id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === "") {
    throw new ScnetError("当前用户信息缺少 id，无法确认登录账号", { status: 502 });
  }
  return {
    cookies: nextCookies ?? normalizeCookies(cookies),
    jwt: refreshed || String(jwt || cookies?.Token || cookies?.jsessionid || ""),
    user: {
      id: String(rawId),
      userName: data.userName === undefined || data.userName === null ? "" : String(data.userName),
      mobilephoneNum: data.mobilephoneNum === undefined || data.mobilephoneNum === null ? "" : String(data.mobilephoneNum),
    },
  };
}

async function resolveAccountId(cookies, options) {
  const sources = [
    async () => {
      const { data } = await acx(cookies, ACX_PATH.accountStatus, { method: "GET", ...options });
      return String(data?.accountId ?? "").trim();
    },
    async () => {
      const { data } = await acx(cookies, ACX_PATH.groupList, { method: "GET", ...options });
      const groups = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
      const leader = groups.find((item) => item?.isGroupLeader === "Leader");
      return String((leader ?? groups[0])?.accountId ?? "").trim();
    },
    async () => {
      const { data } = await acx(cookies, ACX_PATH.clusterUser, { method: "GET", ...options });
      const users = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
      return String(users[0]?.accountId ?? "").trim();
    },
  ];
  for (const source of sources) {
    try {
      const id = await source();
      if (id) return id;
    } catch (error) {
      if (isSessionError(error)) throw error;
    }
  }
  return "";
}

export async function activityApiKey(cookies, { fetchImpl = globalThis.fetch, signal, jwt } = {}) {
  const options = { fetchImpl, signal, token: jwt };
  const create = () => acx(cookies, ACX_PATH.activityApiKey, { method: "POST", body: {}, ...options });
  let result;
  try {
    result = await create();
  } catch (error) {
    if (isSessionError(error) || !SERVICE_NOT_OPENED.test(String(error?.message ?? ""))) throw error;
    const accountId = await resolveAccountId(cookies, options);
    if (accountId) {
      try {
        await acx(cookies, ACX_PATH.authorizeService, { method: "POST", body: { accountId }, ...options });
      } catch {
        /* retry once and surface the platform message */
      }
    }
    result = await create();
  }
  const data = result.data ?? {};
  const key = String(data.apiKey ?? "").trim();
  if (!key.startsWith("sk-")) {
    throw new ScnetError("获取模型服务 API Key 失败：响应里没有 sk- 开头的 apiKey", { status: 502 });
  }
  return { key, baseUrl: String(data.baseUrl ?? "").trim(), cookies: result.cookies ?? normalizeCookies(cookies), jwt: String(jwt ?? "") };
}

export function credentialsOf(auth) {
  return {
    username: String(auth?.metadata?.username ?? ""),
    passwordCipher: String(auth?.metadata?.passwordCipher ?? ""),
  };
}

export async function renewSession({ cookies, jwt, credentials } = {}, { fetchImpl = globalThis.fetch, signal } = {}) {
  const options = { fetchImpl, signal };
  const current = normalizeCookies(cookies) ?? {};
  const token = String(jwt ?? current.Token ?? "").trim();
  try {
    const info = await currentUser(current, { ...options, jwt: token });
    if (info?.cookies?.Token) return { cookies: info.cookies, jwt: info.cookies.Token || info.jwt || token, via: "current-user" };
  } catch (error) {
    if (!isSessionError(error)) throw error;
  }
  if (token) {
    try {
      const renewed = await loginByDesktopToken(token, options);
      return { cookies: renewed.cookies, jwt: renewed.jwt, via: "desktop-token" };
    } catch (error) {
      if (!isSessionError(error)) throw error;
    }
  }
  const username = String(credentials?.username ?? "");
  const passwordCipher = String(credentials?.passwordCipher ?? "");
  if (username && passwordCipher) {
    try {
      const renewed = await loginByPasswordCipher(username, passwordCipher, options);
      return { cookies: renewed.cookies, jwt: renewed.jwt, via: "password" };
    } catch (error) {
      if (!isSessionError(error)) throw error;
    }
  }
  throw new ScnetError("超算互联网登录已失效，请重新登录", { status: 401, code: "401", signIn: "expired" });
}

export function keyOf(auth) {
  const raw = auth?.access ?? auth?.key ?? auth?.token ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

export function cookiesOf(auth) {
  return (
    normalizeCookies(auth?.cookies) ??
    normalizeCookies(auth?.metadata?.cookies) ??
    normalizeCookies(auth?.metadata?.cookie) ??
    normalizeCookies(auth?.cookie)
  );
}

export function jwtOf(auth) {
  const raw = auth?.jwt ?? auth?.metadata?.jwt ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

export function expiryOf(jwt) {
  try {
    const payload = JSON.parse(Buffer.from(String(jwt ?? "").split(".")[1], "base64url").toString("utf8"));
    const exp = Number(payload?.exp);
    // SCNet 返回的 exp 有的是毫秒时间戳、有的是秒；统一转成毫秒。
    if (Number.isFinite(exp) && exp > 0) return exp > 1e12 ? exp : exp * 1000;
  } catch {
    /* opaque token */
  }
  return Date.now() + 25 * 60_000;
}

export { isObject };
