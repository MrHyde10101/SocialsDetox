package com.yali.socialsdetox

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The phone's keys for Instagram's notifications, and opening what was encrypted for them (web push:
 * RFC 8291 "aes128gcm", or its older draft "aesgcm", which Instagram uses). The counterpart of the
 * iPhone app's Shared/PushCrypto.swift, with the same test vectors (tests/push/vectors.json).
 */
class PushKeys(
    /** P-256 private key, 32 bytes: never leaves the phone. */
    val secret: ByteArray,
    /** Its public half, as web push sends it (65 bytes, uncompressed). */
    val public: ByteArray,
    /** Web push's shared "auth" secret, 16 bytes. */
    val auth: ByteArray
) {
    companion object {
        fun make(): PushKeys {
            val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
            val point = (pair.public as ECPublicKey).w
            return PushKeys(
                PushCrypto.fixed((pair.private as ECPrivateKey).s),
                byteArrayOf(4) + PushCrypto.fixed(point.affineX) + PushCrypto.fixed(point.affineY),
                ByteArray(16).also { SecureRandom().nextBytes(it) }
            )
        }
    }
}

object PushCrypto {
    class Problem(message: String) : Exception(message)

    /** What came: the encrypted body and its web push headers. */
    fun open(body: ByteArray, encoding: String, encryption: String, cryptoKey: String, keys: PushKeys): ByteArray = when (encoding.trim().lowercase()) {
        "aesgcm" -> openDraft(body, header(encryption, "salt"), header(cryptoKey, "dh"), keys)
        "aes128gcm" -> openStandard(body, keys)
        else -> throw Problem("unknown encoding")
    }

    /** "aesgcm" (draft-ietf-webpush-encryption-04): salt and sender's key in headers, padding in front. */
    fun openDraft(body: ByteArray, salt: ByteArray, sender: ByteArray, keys: PushKeys): ByteArray {
        val length = byteArrayOf(0, 65)
        val prk = hmac(salt, hmac(hmac(keys.auth, agree(sender, keys)), label("Content-Encoding: auth") + ONE))
        val context = label("P-256") + length + keys.public + length + sender
        val key = hmac(prk, label("Content-Encoding: aesgcm") + context + ONE).copyOf(16)
        val nonce = hmac(prk, label("Content-Encoding: nonce") + context + ONE).copyOf(12)
        val plain = decrypt(body, key, nonce)
        if (plain.size < 2) throw Problem("bad padding")
        val start = 2 + ((plain[0].toInt() and 255) shl 8 or (plain[1].toInt() and 255))
        if (plain.size < start) throw Problem("bad padding")
        return plain.copyOfRange(start, plain.size)
    }

    /** "aes128gcm" (RFC 8188 and 8291): salt and sender's key at the start of the body, padding behind. */
    fun openStandard(body: ByteArray, keys: PushKeys): ByteArray {
        if (body.size <= 21 + 65 || body[20].toInt() != 65) throw Problem("bad headers")
        val sender = body.copyOfRange(21, 21 + 65)
        val secret = hmac(hmac(keys.auth, agree(sender, keys)), label("WebPush: info") + keys.public + sender + ONE)
        val prk = hmac(body.copyOf(16), secret)
        val key = hmac(prk, label("Content-Encoding: aes128gcm") + ONE).copyOf(16)
        val nonce = hmac(prk, label("Content-Encoding: nonce") + ONE).copyOf(12)
        val plain = decrypt(body.copyOfRange(21 + 65, body.size), key, nonce)
        val end = plain.indexOfLast { it.toInt() != 0 }
        if (end < 0 || plain[end].toInt() != 2) throw Problem("bad padding")
        return plain.copyOf(end)
    }

    private val ONE = byteArrayOf(1)

    private fun agree(sender: ByteArray, keys: PushKeys): ByteArray {
        if (sender.size != 65 || sender[0].toInt() != 4) throw Problem("bad key")
        val curve = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)
        val factory = KeyFactory.getInstance("EC")
        val theirs = ECPoint(BigInteger(1, sender.copyOfRange(1, 33)), BigInteger(1, sender.copyOfRange(33, 65)))
        return KeyAgreement.getInstance("ECDH").run {
            init(factory.generatePrivate(ECPrivateKeySpec(BigInteger(1, keys.secret), curve)))
            doPhase(factory.generatePublic(ECPublicKeySpec(theirs, curve)), true)
            generateSecret()
        }
    }

    private fun decrypt(body: ByteArray, key: ByteArray, nonce: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        doFinal(body)
    }

    private fun hmac(key: ByteArray, message: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(message) }

    /** A label as web push writes them: the text and a zero byte. */
    private fun label(text: String) = text.toByteArray() + byteArrayOf(0)

    /** A number as exactly 32 bytes. */
    fun fixed(n: BigInteger): ByteArray {
        val b = n.toByteArray()
        return if (b.size >= 32) b.copyOfRange(b.size - 32, b.size) else ByteArray(32 - b.size) + b
    }

    /** `name=value` out of a header such as "keyid=p256dh;salt=…" or "dh=…;p256ecdsa=…". */
    private fun header(text: String, name: String): ByteArray =
        Regex("(?:^|[;,])\\s*$name=\"?([A-Za-z0-9_+/-]+)").find(text)?.let { bytes(it.groupValues[1]) } ?: throw Problem("no $name")

    fun bytes(base64: String): ByteArray = Base64.getUrlDecoder().decode(base64.trimEnd('=').replace('+', '-').replace('/', '_'))
    fun text(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}
