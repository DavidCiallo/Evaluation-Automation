import { inflateSync } from "zlib";

export interface VfsParsedApplicant {
    name: string;
    reference_number: string;
    passport_no: string;
    appointment_time: string;
    visa_category: string;
}

export interface VfsAppointmentPdf {
    center: string;
    city: string;
    group_urn: string;
    applicants: VfsParsedApplicant[];
    raw_text: string;
}

/** 零依赖 PDF 文本提取（支持 FlateDecode + ToUnicode CMap，兼容 VFS Global 预约信） */
export function extractPdfText(raw: Buffer): string {
    const streams: Buffer[] = [];
    const latin = raw.toString("latin1");
    const reStream = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let m: RegExpExecArray | null;
    while ((m = reStream.exec(latin)) !== null) {
        const buf = Buffer.from(m[1], "latin1");
        try {
            streams.push(inflateSync(buf));
        } catch {
            streams.push(buf);
        }
    }

    // 1. 解析 ToUnicode CMap
    const cmap = new Map<number, string>();
    for (const s of streams) {
        const txt = s.toString("latin1");
        if (!txt.includes("beginbfchar") && !txt.includes("beginbfrange")) continue;
        for (const blk of txt.match(/beginbfchar([\s\S]*?)endbfchar/g) || []) {
            const rePair = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
            let pm: RegExpExecArray | null;
            while ((pm = rePair.exec(blk)) !== null) {
                const src = parseInt(pm[1], 16);
                const hex = pm[2];
                if (hex.length % 4 === 0) {
                    let out = "";
                    for (let i = 0; i < hex.length; i += 4) {
                        out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
                    }
                    cmap.set(src, out);
                } else {
                    cmap.set(src, String.fromCharCode(parseInt(hex, 16)));
                }
            }
        }
        for (const blk of txt.match(/beginbfrange([\s\S]*?)endbfrange/g) || []) {
            const reRange = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
            let rm: RegExpExecArray | null;
            while ((rm = reRange.exec(blk)) !== null) {
                const a = parseInt(rm[1], 16);
                const b = Math.min(parseInt(rm[2], 16), a + 512);
                const d = parseInt(rm[3], 16);
                for (let code = a; code <= b; code++) {
                    cmap.set(code, String.fromCharCode(d + (code - a)));
                }
            }
        }
    }

    // 2. 提取内容流中的 (...)Tj 文本
    const lines: string[] = [];
    for (const s of streams) {
        const dec = s.toString("latin1");
        if (!dec.includes("Tj") && !dec.includes("TJ")) continue;
        const reLit = /\((?:\\.|[^\\()])*\)\s*Tj/g;
        let lm: RegExpExecArray | null;
        while ((lm = reLit.exec(dec)) !== null) {
            const full = lm[0];
            const inner = full.slice(1, full.lastIndexOf(")"));
            const bytes: number[] = [];
            for (let i = 0; i < inner.length; i++) {
                if (inner[i] === "\\" && i + 1 < inner.length) {
                    const nxt = inner[i + 1];
                    if (nxt === "n") { bytes.push(10); i++; }
                    else if (nxt === "r") { bytes.push(13); i++; }
                    else if (nxt === "t") { bytes.push(9); i++; }
                    else if (nxt === "b") { bytes.push(8); i++; }
                    else if (nxt === "f") { bytes.push(12); i++; }
                    else if (nxt === "(" || nxt === ")" || nxt === "\\") { bytes.push(nxt.charCodeAt(0)); i++; }
                    else if (/[0-7]/.test(nxt)) {
                        const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] || nxt;
                        bytes.push(parseInt(oct, 8) & 0xff);
                        i += oct.length;
                    } else {
                        bytes.push(nxt.charCodeAt(0));
                        i++;
                    }
                } else {
                    bytes.push(inner.charCodeAt(i));
                }
            }

            let out = "";
            if (cmap.size > 0 && bytes.length >= 2 && bytes.length % 2 === 0 && bytes[0] === 0) {
                for (let j = 0; j < bytes.length; j += 2) {
                    const code = (bytes[j] << 8) | bytes[j + 1];
                    out += cmap.get(code) ?? (code >= 3 && code <= 95 ? String.fromCharCode(code + 29) : " ");
                }
            } else if (cmap.size > 0) {
                out = bytes.map((b) => cmap.get(b) ?? String.fromCharCode(b)).join("");
            } else {
                out = Buffer.from(bytes).toString("latin1");
            }
            const trimmed = out.trim();
            if (trimmed) lines.push(trimmed);
        }
    }
    return lines.join("\n");
}

function normalizeVfsDateTime(raw: string): string {
    // e.g. "24-12-2026 9:00" or "2026-12-24 09:00"
    const s = String(raw || "").trim();
    let m = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2}):(\d{2})/);
    if (m) {
        return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")} ${m[4].padStart(2, "0")}:${m[5]}`;
    }
    m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})/);
    if (m) {
        return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")} ${m[4].padStart(2, "0")}:${m[5]}`;
    }
    return s;
}

export function parseVfsAppointmentPdf(raw: Buffer): VfsAppointmentPdf {
    const text = extractPdfText(raw);
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const center = lines.find((l) => /Visa Application Centre/i.test(l)) || "";
    const cityMatch = center.match(/Visa Application Centre\s*[-–]\s*([A-Za-z\s]+)/i);
    const city = cityMatch ? cityMatch[1].trim() : "";
    const urnMatch = text.match(/Group\s+URN\s*[-:]\s*([A-Z0-9]+)/i);
    const group_urn = urnMatch ? urnMatch[1].trim() : "";

    const applicants: VfsParsedApplicant[] = [];
    // 在 "Visa Category" 表头之后，每 5 行一组：Applicant Name / Reference Number / Passport Number / Appointment date & time / Visa Category
    const headerIdx = lines.findIndex((l) => /^Visa Category$/i.test(l));
    if (headerIdx >= 0) {
        let i = headerIdx + 1;
        while (i + 3 < lines.length) {
            const name = lines[i];
            if (/^(If the date|Thank you|Please note|For more)/i.test(name)) break;
            const ref = lines[i + 1] || "";
            const passport = lines[i + 2] || "";
            const dtRaw = lines[i + 3] || "";
            const cat = lines[i + 4] || "";
            if (/^[A-Z0-9]{5,18}$/i.test(passport) && /\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(dtRaw)) {
                applicants.push({
                    name: name.replace(/\s+/g, " ").trim().toUpperCase(),
                    reference_number: ref.trim(),
                    passport_no: passport.trim().toUpperCase(),
                    appointment_time: normalizeVfsDateTime(dtRaw),
                    visa_category: cat.trim(),
                });
                i += 5;
            } else {
                i += 1;
            }
        }
    }

    return { center, city, group_urn, applicants, raw_text: text };
}
