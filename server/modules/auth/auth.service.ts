import crypto from "crypto";
import { aesDecrypt, aesEncrypt, hashGenerate } from "../../methods/crypto";
import { AccountEntity } from "../../../shared/modules/account/account.entity";
import Repository from "../../lib/repository";

const accountRepository: Repository<AccountEntity> = Repository.instance("Account");

export function isModernPasswordHash(hash: string): boolean {
    return hash.startsWith("$argon2") || hash.startsWith("$2a$") || hash.startsWith("$2b$") || hash.startsWith("$2y$");
}

export async function hashPassword(password: string): Promise<string> {
    return Bun.password.hash(password);
}

export async function verifyPassword(
    password: string,
    stored: string | null | undefined,
): Promise<{ ok: boolean; needsUpgrade: boolean }> {
    if (!stored || stored === "$mock_no_login") return { ok: false, needsUpgrade: false };
    if (isModernPasswordHash(stored)) {
        const ok = await Bun.password.verify(password, stored).catch(() => false);
        return { ok, needsUpgrade: false };
    }
    // 兼容历史裸 SHA-256 哈希，登录成功后静默升级为加盐 Argon2
    const legacy = hashGenerate(password);
    const a = Buffer.from(legacy, "utf8");
    const b = Buffer.from(String(stored), "utf8");
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    return { ok, needsUpgrade: ok };
}

export async function loginUser(email: string, password: string): Promise<{ token?: string }> {
    const emailItem = await accountRepository.findOne({ email });
    if (!emailItem) return {};
    const { ok, needsUpgrade } = await verifyPassword(password, emailItem.password);
    if (!ok) return {};
    if (needsUpgrade) {
        try {
            const upgraded = await hashPassword(password);
            await accountRepository.update({ id: emailItem.id }, { password: upgraded });
        } catch (e) {
            console.warn("[auth] 静默升级密码哈希失败（不影响登录）:", e);
        }
    }
    return { token: genTokenForIdentify(email) };
}

export async function registerUser(name: string, email: string, password: string): Promise<AccountEntity | null> {
    const exist = await accountRepository.findOne({ email });
    if (exist) { return null; }
    const hashed = await hashPassword(password);
    return await accountRepository.insert({ name, email, password: hashed });
}

export function genTokenForIdentify(identity: string, expried: number = 1000 * 60 * 60 * 24): string {
    expried = Date.now() + expried;
    const token = [identity, expried.toString()].join("|-|");
    return aesEncrypt(token);
}

export function getIdentifyByVerify(token: string): string | null {
    const dt = aesDecrypt(token);
    if (!dt) return null;
    const [identity, expried] = dt.split("|-|");
    if (Date.now() > Number(expried)) return null;
    return identity;
}
