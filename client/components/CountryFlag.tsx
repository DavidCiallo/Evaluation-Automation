import gb from "flag-icons/flags/4x3/gb.svg"
import fr from "flag-icons/flags/4x3/fr.svg"
import cn from "flag-icons/flags/4x3/cn.svg"
import es from "flag-icons/flags/4x3/es.svg"
import it from "flag-icons/flags/4x3/it.svg"
import de from "flag-icons/flags/4x3/de.svg"
import is from "flag-icons/flags/4x3/is.svg"
import no from "flag-icons/flags/4x3/no.svg"
import ch from "flag-icons/flags/4x3/ch.svg"
import nl from "flag-icons/flags/4x3/nl.svg"
import gr from "flag-icons/flags/4x3/gr.svg"
import pt from "flag-icons/flags/4x3/pt.svg"
import at from "flag-icons/flags/4x3/at.svg"
import be from "flag-icons/flags/4x3/be.svg"
import se from "flag-icons/flags/4x3/se.svg"
import dk from "flag-icons/flags/4x3/dk.svg"
import fi from "flag-icons/flags/4x3/fi.svg"
import cz from "flag-icons/flags/4x3/cz.svg"
import hu from "flag-icons/flags/4x3/hu.svg"
import pl from "flag-icons/flags/4x3/pl.svg"
import ru from "flag-icons/flags/4x3/ru.svg"
import us from "flag-icons/flags/4x3/us.svg"
import jp from "flag-icons/flags/4x3/jp.svg"
import kr from "flag-icons/flags/4x3/kr.svg"
import au from "flag-icons/flags/4x3/au.svg"
import ca from "flag-icons/flags/4x3/ca.svg"
import nz from "flag-icons/flags/4x3/nz.svg"
import sg from "flag-icons/flags/4x3/sg.svg"
import ae from "flag-icons/flags/4x3/ae.svg"
import eu from "flag-icons/flags/4x3/eu.svg"

const FLAG_URLS: Record<string, string> = {
    gb, fr, cn, es, it, de, is, no, ch, nl, gr, pt, at, be, se, dk, fi, cz, hu, pl, ru, us, jp, kr, au, ca, nz, sg, ae, eu,
}

const PLACE_ISO: Array<[RegExp, string]> = [
    [/英国|伦敦|曼彻斯特|爱丁堡|伯明翰|uk|gb|london/i, "gb"],
    [/法国|巴黎|里昂|马赛|法签|france|paris|^fr$/i, "fr"],
    [/台湾|中国台湾|台北|高雄|台中|taiwan|^tw$/i, "cn"],
    [/香港|中国香港|澳门|中国澳门|hong\s*kong|macau/i, "cn"],
    [/中国|北京|上海|广州|深圳|成都|杭州|南京|武汉|西安|重庆|昆明|长沙|福州|厦门|青岛|大连|哈尔滨|济南|沈阳|china|^cn$/i, "cn"],
    [/西班牙|马德里|巴塞罗那|西签|spain|^es$/i, "es"],
    [/意大利|罗马|米兰|italy|^it$/i, "it"],
    [/德国|柏林|慕尼黑|法兰克福|germany|^de$/i, "de"],
    [/冰岛|雷克雅未克|iceland|^is$/i, "is"],
    [/挪威|奥斯陆|norway|^no$/i, "no"],
    [/瑞士|日内瓦|苏黎世|switzerland|^ch$/i, "ch"],
    [/荷兰|阿姆斯特丹|netherlands|^nl$/i, "nl"],
    [/希腊|雅典|greece|^gr$/i, "gr"],
    [/葡萄牙|里斯本|portugal|^pt$/i, "pt"],
    [/奥地利|维也纳|austria|^at$/i, "at"],
    [/比利时|布鲁塞尔|belgium|^be$/i, "be"],
    [/瑞典|斯德哥尔摩|sweden|^se$/i, "se"],
    [/丹麦|哥本哈根|denmark|^dk$/i, "dk"],
    [/芬兰|赫尔辛基|finland|^fi$/i, "fi"],
    [/捷克|布拉格|czech|^cz$/i, "cz"],
    [/匈牙利|布达佩斯|hungary|^hu$/i, "hu"],
    [/波兰|华沙|poland|^pl$/i, "pl"],
    [/俄罗斯|莫斯科|russia|^ru$/i, "ru"],
    [/美国|纽约|洛杉矶|旧金山|芝加哥|华盛顿|usa|^us$/i, "us"],
    [/日本|东京|大阪|japan|^jp$/i, "jp"],
    [/韩国|首尔|korea|^kr$/i, "kr"],
    [/澳大利亚|悉尼|墨尔本|australia|^au$/i, "au"],
    [/加拿大|多伦多|温哥华|canada|^ca$/i, "ca"],
    [/新西兰|奥克兰|new zealand|^nz$/i, "nz"],
    [/新加坡|singapore|^sg$/i, "sg"],
    [/阿联酋|迪拜|uae|^ae$/i, "ae"],
    [/申根|欧盟|欧洲|schengen|^eu$/i, "eu"],
]

export function placeToIso(place: string | null | undefined): string | null {
    const s = String(place || "").trim()
    if (!s) return null
    for (const [re, code] of PLACE_ISO) {
        if (re.test(s)) return code
    }
    return null
}

/** 把出发地（如“中国北京”、“英国伦敦”）归并为简短国家/地区名 */
export function placeToCountryLabel(place: string | null | undefined): string {
    const s = String(place || "").trim()
    if (!s) return ""
    if (/台湾|台北|高雄|台中|taiwan/i.test(s)) return "中国台湾"
    if (/香港|hong\s*kong/i.test(s)) return "中国香港"
    if (/澳门|macau/i.test(s)) return "中国澳门"
    if (/中国|北京|上海|广州|深圳|成都|杭州|南京|武汉|西安|重庆|昆明|长沙|福州|厦门|青岛|大连|哈尔滨|济南|沈阳|china/i.test(s)) return "中国"
    if (/英国|伦敦|曼彻斯特|爱丁堡|伯明翰|uk|gb|london/i.test(s)) return "英国"
    if (/美国|纽约|洛杉矶|旧金山|芝加哥|华盛顿|西雅图|波士顿|usa/i.test(s)) return "美国"
    return s
}

const SIZE_CLS = {
    xs: "h-3 w-4",
    sm: "h-3.5 w-5",
    md: "h-4 w-6",
    lg: "h-5 w-7",
}

export function CountryFlag({
    place,
    code,
    size = "sm",
    className = "",
}: {
    place?: string | null
    code?: string | null
    size?: "xs" | "sm" | "md" | "lg"
    className?: string
}) {
    const iso = (code || placeToIso(place) || "").toLowerCase()
    const src = iso ? FLAG_URLS[iso] : undefined
    if (!src) return null
    return (
        <img
            src={src}
            alt={place || iso}
            title={place || iso.toUpperCase()}
            loading="lazy"
            className={`inline-block shrink-0 rounded-[2px] object-cover shadow-2xs ring-1 ring-black/10 ${SIZE_CLS[size]} ${className}`}
        />
    )
}
