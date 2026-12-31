package com.yali.socialsdetox

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** What a notification says about its chat (the iPhone app's Shared/Chats.swift). */
data class ChatHint(
    /** The chat's numbers, as in its link. */
    val links: List<String> = emptyList(),
    /** Its own number for the chat (`f`), of a kind not known for certain. */
    val number: String = "",
    /** The sender's Instagram number. */
    val user: String = "",
    /** The chat's or the sender's name. */
    val names: List<String> = emptyList(),
    val group: Boolean = false
) {
    /** The numbers its address may have, the likeliest first, for a chat that's not in the list. */
    val numbers: List<String> get() = (if (number.length >= 14) listOf(number) else emptyList()) + links.filter { it != number }

    fun pack(): String = JSONObject().put("links", JSONArray(links)).put("number", number).put("user", user)
        .put("names", JSONArray(names)).put("group", group).toString()

    companion object {
        fun unpack(text: String?): ChatHint? = runCatching {
            val o = JSONObject(text ?: "")
            ChatHint(texts(o.optJSONArray("links")), o.optString("number"), o.optString("user"), texts(o.optJSONArray("names")), o.optBoolean("group"))
        }.getOrNull()
    }
}

private fun texts(list: JSONArray?): List<String> = (0 until (list?.length() ?: 0)).map { list!!.optString(it) }

/** One of the latest chats, as inbox-look.js gives them. */
class Chat(val ids: List<String>, val title: String, val group: Boolean, val people: List<Person>, val last: Last? = null) {
    data class Person(val id: String, val name: String, val full: String, val picture: String = "")
    /** The newest message; `at` in seconds since 1970. */
    class Last(val user: String, val mine: Boolean, val text: String, val at: Double)

    fun json(): JSONObject = JSONObject().put("ids", JSONArray(ids)).put("title", title).put("group", group)
        .put("people", JSONArray(people.map { JSONObject().put("id", it.id).put("name", it.name).put("full", it.full).put("picture", it.picture) }))

    companion object {
        fun list(array: JSONArray?): List<Chat> = (0 until (array?.length() ?: 0)).mapNotNull { array!!.optJSONObject(it) }.map { o ->
            val people = o.optJSONArray("people")
            Chat(texts(o.optJSONArray("ids")), o.optString("title"), o.optBoolean("group"),
                (0 until (people?.length() ?: 0)).mapNotNull { people!!.optJSONObject(it) }
                    .map { Person(it.optString("id"), it.optString("name"), it.optString("full"), it.optString("picture")) },
                o.optJSONObject("last")?.let { Last(it.optString("user"), it.optBoolean("mine"), it.optString("text"), it.optDouble("at", 0.0)) })
        }

        fun address(id: String): String? =
            if (id.isNotEmpty() && id.all { it in '0'..'9' }) "${PushNote.SITE}/direct/t/$id/" else null

        /** The chat a notification is about: by its numbers, then by who wrote, then by name (only if one fits). */
        fun match(chats: List<Chat>, hint: ChatHint): Chat? {
            val numbers = (hint.links + hint.number).filter { it.isNotEmpty() }.toSet()
            chats.firstOrNull { c -> c.ids.any { it in numbers } }?.let { return it }
            if (!hint.group) for (id in listOf(hint.user, hint.number)) {
                // (some notifications give the other person's number as the chat's)
                if (id.isNotEmpty()) chats.firstOrNull { c -> !c.group && c.people.any { it.id == id } }?.let { return it }
            }
            for (name in hint.names) {
                val fits = chats.filter { c -> same(c.title, name) || (!c.group && c.people.any { same(it.name, name) || same(it.full, name) }) }
                val right = if (fits.size > 1) fits.filter { it.group == hint.group } else fits
                if (right.size == 1) return right[0]
            }
            return null
        }

        private fun same(a: String, b: String) = a.isNotBlank() && a.trim().equals(b.trim(), ignoreCase = true)
    }
}

/** An opened notification: what to show, and what a tap opens (as in the iPhone app's Shared/PushCrypto.swift). */
class PushNote private constructor(
    val isMessage: Boolean,
    val title: String,
    val body: String,
    /** Notifications of one chat are grouped. */
    val thread: String,
    val url: String,
    /** Who wrote, what, and under which other name (a group's, or the same person's full name). */
    val sender: String,
    val words: String,
    val under: String?,
    /** The sender's picture, if the notification brings its address. */
    val picture: String,
    val hint: ChatHint,
    /** What it looked like, without names or text (for the diagnostics). */
    val shape: String
) {
    companion object {
        const val SITE = "https://www.instagram.com"

        private fun text(v: Any?): String = when (v) { is String -> v; is Number -> v.toString(); else -> "" }

        fun read(data: ByteArray): PushNote? {
            val o = runCatching { JSONObject(String(data)) }.getOrNull() ?: return null
            val params = HashMap<String, String>()
            o.optJSONObject("params")?.let { p -> p.keys().forEach { params[it] = text(p.opt(it)) } }
            fun param(name: String) = params[name] ?: ""
            val type = text(o.opt("type")); val href = text(o.opt("href")); val chat = text(o.opt("t")); val id = text(o.opt("n"))
            val message = text(o.opt("message"))

            val lower = "$type $href".lowercase()
            val isMessage = "direct" in lower || "msg" in lower || id.startsWith("mid.") || param("mid").startsWith("mid.") ||
                ("ts" in params && "cc" in params)
            val (title, said, own) = if (isMessage) split(message, chat) else Triple("Instagram", message, true)
            val body = said.ifEmpty { if (isMessage) "New message" else "New notification" }

            // No href in real ones (Dec 2026); among the params `t_id` (the chat's long number), `f` (a shorter
            // one), `s` (who sent it), `u` (whom it's for: you), `a` (the sender's picture), `ig` (direct_v2?id=…)
            val links = (numbers(href) + param("t_id") + numbers("?" + param("ig").replace("?", "&")))
                .filter { n -> n.length >= 5 && n.all { it in '0'..'9' } }.distinct()

            // the sender's name in front of the text, under the chat's: "Trip", "maya: hi"; not in someone's own
            // chat, where the name in front has just been taken off
            val group = param("aud_gn").isNotEmpty() || "group" in param("network_classification").lowercase()
            var sender = title; var words = body; var under: String? = null
            val colon = body.indexOf(": ")
            if (isMessage && chat.isNotEmpty() && !own && colon >= 0) {
                val who = body.substring(0, colon)
                if (NAME.matches(who) || (group && who.isNotEmpty() && who.length <= 60)) {
                    sender = who; words = body.substring(colon + 2); under = title
                }
            }
            val picture = listOf(text(o.opt("ppu")), param("a")).firstOrNull { it.startsWith("https://") } ?: ""
            val hint = ChatHint(links, param("f"), params["s"] ?: param("u"),
                if (isMessage) listOf(title, if (group) "" else sender).filter { it.isNotEmpty() && it != "Instagram" } else emptyList(), group)
            val thread = if (isMessage) "chat-" + (params["f"] ?: chat.ifEmpty { title }) else "instagram"
            val shape = "${if (isMessage) "message" else "other"}: type ${type.take(40).ifEmpty { "-" }}, href ${if (href.isEmpty()) "no" else "yes"}, " +
                "t ${chat.length} chars, ${if (group) "group, " else ""}picture ${if (picture.isEmpty()) "no" else if (pictureAllowed(picture)) "yes" else "elsewhere"}, " +
                "chat numbers ${links.size}, text ${message.length} chars, params " + params.keys.sorted().joinToString(" ") { "$it=${mask(param(it))}" }
            return PushNote(isMessage, title, body, thread, link(href, isMessage), sender, words, under, picture, hint, shape)
        }

        private val NAME = Regex("[a-z0-9._]{1,30}")

        /** "maya: hi" in her own chat is "maya" and "hi"; "[account] " in front goes. Third: the name was the chat's own. */
        private fun split(message: String, chat: String): Triple<String, String, Boolean> {
            var text = message.trim()
            val end = text.indexOf("] ")
            if (text.startsWith("[") && end in 1..40) text = text.substring(end + 2)
            val name = chat.trim()
            if (name.isNotEmpty()) return if (text.startsWith("$name: ")) Triple(name, text.substring(name.length + 2), true) else Triple(name, text, false)
            val colon = text.indexOf(": ")
            if (colon in 1..60 && '\n' !in text.substring(0, colon)) return Triple(text.substring(0, colon), text.substring(colon + 2), true)
            return Triple("Instagram", text, true)
        }

        /** The chat's numbers in a link: /direct/t/123/, instagram://direct_v2?id=123, …?thread_id=123 */
        fun numbers(href: String): List<String> = listOf("/direct/(?:t|v2|thread)/([0-9]{5,})", "[?&](?:id|t|tid|thread|thread_id|thread_key|threadid)=([0-9]{5,})")
            .flatMap { p -> Regex(p, RegexOption.IGNORE_CASE).findAll(href).map { it.groupValues[1] } }.distinct()

        /** The chat (or whatever it's about) on instagram.com; the inbox when a message doesn't say which. */
        private fun link(href: String, isMessage: Boolean): String {
            val inbox = "$SITE/direct/inbox/"
            val fallback = if (isMessage) inbox else "$SITE/"
            Regex("direct_v2\\?(?:[^#]*&)?(?:id|thread_id)=([0-9]+)").find(href)?.let { return Chat.address(it.groupValues[1]) ?: fallback }
            val url = if (href.isEmpty()) null else runCatching { URI("$SITE/").resolve(href) }.getOrNull()
            val host = url?.host?.lowercase() ?: ""
            if (url == null || url.scheme != "https" || !(host == "instagram.com" || host.endsWith(".instagram.com"))) return fallback
            return if (isMessage && url.path?.startsWith("/direct") != true) inbox else url.toString()
        }

        /** Only Instagram's own picture servers are asked. */
        fun pictureAllowed(address: String): Boolean {
            val url = runCatching { URI(address) }.getOrNull() ?: return false
            return url.scheme == "https" && Site.matches(url.host?.lowercase() ?: "", listOf("cdninstagram.com", "fbcdn.net", "fbsbx.com"))
        }

        private fun mask(v: String) = when {
            v.isEmpty() -> "-"
            v.startsWith("mid.") -> "mid"
            v.all { it in '0'..'9' } -> "#${v.length}"
            else -> "a${v.length}"
        }
    }
}
