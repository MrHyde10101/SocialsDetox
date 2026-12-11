package com.yali.socialsdetox

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

/**
 * "Translate to English" on YouTube comments (the iPhone app's CommentTranslator). The page sends
 * its comments; the app says which ones are in another language (by script, and for Latin-script
 * text by common words), and translates the one you tap with Google Translate's public endpoint.
 */
object Translator {
    private const val TARGET = "en"
    private val pool = Executors.newFixedThreadPool(2)
    private var offered = 0
    private var translated = 0
    private var failed = 0

    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean {
        if (h.site != Site.YOUTUBE) return false
        when (type) {
            "commentLangs" -> {
                val items = body.optJSONArray("items") ?: return true
                val out = JSONObject()
                for (i in 0 until items.length()) {
                    val item = items.optJSONObject(i) ?: continue
                    val id = item.optString("id")
                    if (id.isEmpty()) continue
                    val lang = language(item.optString("text")) ?: ""
                    if (lang.isNotEmpty()) offered++
                    out.put(id, lang)
                }
                a.run(h.web, "window.__detox && __detox.trOffer && __detox.trOffer($out);")
                return true
            }
            "translateComment" -> {
                val id = body.optString("id")
                val text = body.optString("text")
                pool.execute {
                    val result = runCatching { translate(text) }.getOrNull()
                    a.main.post {
                        if (result == null) failed++ else translated++
                        val args = JSONArray().put(id).put(result ?: JSONObject.NULL)
                        a.run(h.web, "window.__detox && __detox.trDone && __detox.trDone.apply(null, $args);")
                    }
                }
                return true
            }
        }
        return false
    }

    // MARK: - Which language

    private val stopwords: Map<String, Set<String>> = mapOf(
        "en" to setOf("the", "and", "is", "are", "this", "that", "you", "it", "of", "to", "in", "for", "was", "with", "what", "so", "but", "not", "he", "she", "they", "my", "your", "be", "have", "just", "like", "love", "i", "me", "we", "on", "at", "all"),
        "es" to setOf("el", "la", "los", "las", "que", "es", "por", "para", "con", "una", "un", "pero", "muy", "como", "más", "mas", "esto", "este", "esta", "yo", "tu", "del", "se", "lo", "qué", "también", "gracias", "hermoso", "y"),
        "fr" to setOf("le", "les", "des", "est", "et", "une", "un", "pour", "dans", "que", "qui", "pas", "avec", "sur", "c'est", "je", "vous", "nous", "très", "mais", "du", "au", "trop", "merci", "j'ai"),
        "de" to setOf("der", "die", "das", "und", "ist", "nicht", "ich", "du", "mit", "ein", "eine", "auf", "für", "sehr", "auch", "wie", "aber", "es", "zu", "den", "dem", "sind", "danke"),
        "pt" to setOf("o", "os", "as", "que", "é", "não", "nao", "com", "uma", "um", "para", "muito", "mais", "isso", "eu", "você", "voce", "mas", "do", "da", "dos", "obrigado", "também"),
        "it" to setOf("il", "che", "è", "non", "per", "con", "una", "sono", "della", "questo", "molto", "anche", "ma", "io", "di", "gli", "grazie", "bellissimo", "sei"),
        "nl" to setOf("de", "het", "een", "en", "is", "niet", "dat", "ik", "je", "van", "met", "voor", "op", "zijn", "maar", "ook", "heel", "dit", "wat"),
        "tr" to setOf("bir", "ve", "bu", "çok", "için", "ne", "da", "de", "ben", "sen", "mi", "gibi", "var", "yok", "ama", "daha", "teşekkürler"),
        "id" to setOf("yang", "dan", "di", "ini", "itu", "tidak", "aku", "saya", "kamu", "dengan", "untuk", "ada", "juga", "sangat", "bagus", "banget", "ya"),
        "pl" to setOf("nie", "jest", "to", "się", "na", "że", "jak", "ale", "co", "tak", "bardzo", "ten", "mnie", "dla", "już", "dziękuję")
    )

    /** The language to translate from, or null when it reads as English/Hebrew or can't be told. */
    fun language(text: String): String? {
        val sample = text.replace(Regex("https?://\\S+|[@#]\\S+|\\d+(:\\d+)+"), " ")
        val counts = HashMap<Character.UnicodeScript, Int>()
        var letters = 0
        var i = 0
        while (i < sample.length) {
            val cp = sample.codePointAt(i)
            if (Character.isLetter(cp)) {
                letters++
                val script = runCatching { Character.UnicodeScript.of(cp) }.getOrNull()
                if (script != null) counts[script] = (counts[script] ?: 0) + 1
            }
            i += Character.charCount(cp)
        }
        if (letters < 4) return null
        val top = counts.maxByOrNull { it.value }?.key ?: return null
        return when (top) {
            Character.UnicodeScript.LATIN -> latin(sample)
            Character.UnicodeScript.HEBREW -> null
            Character.UnicodeScript.HAN ->
                if ((counts[Character.UnicodeScript.HIRAGANA] ?: 0) + (counts[Character.UnicodeScript.KATAKANA] ?: 0) > 0) "ja" else "zh"
            Character.UnicodeScript.HIRAGANA, Character.UnicodeScript.KATAKANA -> "ja"
            Character.UnicodeScript.HANGUL -> "ko"
            Character.UnicodeScript.ARABIC -> "ar"
            Character.UnicodeScript.CYRILLIC -> "ru"
            Character.UnicodeScript.GREEK -> "el"
            Character.UnicodeScript.THAI -> "th"
            Character.UnicodeScript.DEVANAGARI -> "hi"
            Character.UnicodeScript.BENGALI -> "bn"
            Character.UnicodeScript.TAMIL -> "ta"
            Character.UnicodeScript.ARMENIAN -> "hy"
            Character.UnicodeScript.GEORGIAN -> "ka"
            Character.UnicodeScript.COMMON, Character.UnicodeScript.INHERITED -> null
            else -> "auto"
        }
    }

    /** Latin letters: only when another language's common words clearly outnumber English ones. */
    private fun latin(text: String): String? {
        val words = text.lowercase().split(Regex("[^\\p{L}']+")).filter { it.isNotEmpty() }
        if (words.size < 3) return null
        val scores = stopwords.mapValues { (_, set) -> words.count { it in set } }
        val en = scores["en"] ?: 0
        val best = scores.filterKeys { it != "en" }.maxByOrNull { it.value } ?: return null
        if (best.value >= 2 && best.value > en * 1.5) return best.key
        if (best.value >= 1 && en == 0 && words.size >= 4 && best.value * 4 >= words.size) return best.key
        return null
    }

    // MARK: - Translating

    private fun translate(text: String): String? {
        val parts = ArrayList<String>()
        for (chunk in chunks(text.take(5000), 900)) {
            val q = URLEncoder.encode(chunk, "UTF-8")
            val url = URL("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=$TARGET&dt=t&ie=UTF-8&oe=UTF-8&q=$q")
            val conn = url.openConnection() as HttpURLConnection
            conn.connectTimeout = 12000
            conn.readTimeout = 12000
            if (conn.responseCode != 200) return null
            val json = JSONArray(conn.inputStream.bufferedReader().use { it.readText() })
            val segments = json.optJSONArray(0) ?: return null
            val out = StringBuilder()
            for (s in 0 until segments.length()) {
                val piece = segments.optJSONArray(s)?.optString(0) ?: continue
                if (piece != "null") out.append(piece)
            }
            if (out.isEmpty()) return null
            parts.add(out.toString())
        }
        val joined = parts.joinToString("\n").trim()
        return joined.ifEmpty { null }
    }

    private fun chunks(text: String, limit: Int): List<String> {
        if (text.length <= limit) return listOf(text)
        val out = ArrayList<String>()
        var current = StringBuilder()
        for (line in text.split("\n")) {
            var rest = line
            while (rest.length > limit) {
                if (current.isNotEmpty()) { out.add(current.toString()); current = StringBuilder() }
                out.add(rest.take(limit))
                rest = rest.drop(limit)
            }
            if (current.length + rest.length + 1 > limit && current.isNotEmpty()) {
                out.add(current.toString())
                current = StringBuilder()
            }
            if (current.isNotEmpty()) current.append('\n')
            current.append(rest)
        }
        if (current.isNotEmpty()) out.add(current.toString())
        return out
    }

    fun diagnostics(): List<String> = listOf("comment translation: offered $offered, translated $translated, failed $failed")
}
