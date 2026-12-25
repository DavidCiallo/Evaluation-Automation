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

/**
 * 完整 Unicode PDF 文本提取（基于 pdfjs-dist，支持中文/CID 字体/TJ 数组/压缩流），
 * 失败时自动回退到零依赖 extractPdfText。
 */
export async function extractPdfTextAsync(raw: Buffer, maxPages = 6): Promise<string> {
    try {
        const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
        const loadingTask = pdfjs.getDocument({
            data: new Uint8Array(raw),
            useSystemFonts: true,
            disableFontFace: true,
            isEvalSupported: false,
            verbosity: 0,
        });
        const doc = await loadingTask.promise;
        const pageCount = Math.min(doc.numPages || 0, maxPages);
        const pages: string[] = [];
        for (let i = 1; i <= pageCount; i++) {
            const page = await doc.getPage(i);
            const content = await page.getTextContent();
            const line = (content.items || [])
                .map((it: any) => (typeof it?.str === "string" ? it.str : ""))
                .join(" ")
                .replace(/\s+/g, " ")
                .trim();
            if (line) pages.push(line);
        }
        try {
            if (typeof doc.destroy === "function") await doc.destroy();
            else if (typeof loadingTask.destroy === "function") await loadingTask.destroy();
        } catch {
            // ignore cleanup error
        }
        // pdfjs 成功解析后直接返回（空字符串表示纯扫描/图片型 PDF，绝不回退到容易出乱码的 sync 解析）
        return pages.join("\n").trim();
    } catch {
        // 仅当 pdfjs 本身报错时才回退到零依赖 extractPdfText
        return extractPdfText(raw);
    }
}

/**
 * 从扫描版/图片型 PDF 中直接提取内嵌 JPEG 页面（/DCTDecode 原生字节，零原生依赖），
 * 用于 pdfjs 无文字层时回退给多模态 Vision 模型识图审阅。
 */
export function extractPdfEmbeddedJpegs(raw: Buffer, maxImages = 2, minBytes = 5_000, maxBytes = 3_500_000): Buffer[] {
    const out: Buffer[] = [];
    let pos = 0;
    while (pos < raw.length - 4 && out.length < maxImages) {
        // JPEG SOI marker: FF D8 FF
        const start = raw.indexOf(Buffer.from([0xff, 0xd8, 0xff]), pos);
        if (start < 0) break;
        // 查找对应的 EOI marker: FF D9（从 start+2 之后搜索，支持跳过过小缩略图）
        let end = -1;
        let searchFrom = start + 2;
        while (searchFrom < raw.length - 1) {
            const eoi = raw.indexOf(Buffer.from([0xff, 0xd9]), searchFrom);
            if (eoi < 0) break;
            const len = eoi + 2 - start;
            if (len > maxBytes) break;
            // 下一个字节通常是 endstream / 换行，确认不是内部伪 EOI
            const next = raw.slice(eoi + 2, Math.min(raw.length, eoi + 24)).toString("latin1");
            if (next.includes("endstream") || len >= minBytes) {
                end = eoi + 2;
                if (next.includes("endstream")) break;
            }
            searchFrom = eoi + 2;
        }
        if (end > start && end - start >= minBytes && end - start <= maxBytes) {
            out.push(raw.subarray(start, end));
            pos = end;
        } else {
            pos = start + 3;
        }
    }
    return out;
}
