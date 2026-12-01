package com.example

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Pure JVM helper for salted SHA-256 Owner Passcode hashing and constant-time verification.
 * Never stores or checks any hardcoded default password.
 */
object PasscodeSecurity {
  private const val B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

  private fun encodeBase64(data: ByteArray): String {
    val out = StringBuilder(((data.size + 2) / 3) * 4)
    var i = 0
    while (i < data.size) {
      val b0 = data[i++].toInt() and 0xFF
      val hasB1 = i < data.size
      val b1 = if (hasB1) data[i++].toInt() and 0xFF else 0
      val hasB2 = i < data.size
      val b2 = if (hasB2) data[i++].toInt() and 0xFF else 0

      out.append(B64_CHARS[b0 ushr 2])
      out.append(B64_CHARS[((b0 and 0x03) shl 4) or (b1 ushr 4)])
      out.append(if (hasB1) B64_CHARS[((b1 and 0x0F) shl 2) or (b2 ushr 6)] else '=')
      out.append(if (hasB2) B64_CHARS[b2 and 0x3F] else '=')
    }
    return out.toString()
  }

  private fun decodeBase64(input: String): ByteArray {
    val clean = input.trim().replace("\n", "").replace("\r", "")
    if (clean.isEmpty() || clean.length % 4 != 0) return ByteArray(0)
    val padding = when {
      clean.endsWith("==") -> 2
      clean.endsWith("=") -> 1
      else -> 0
    }
    val out = ByteArray((clean.length / 4) * 3 - padding)
    var outIdx = 0
    var i = 0
    while (i < clean.length) {
      val c0 = B64_CHARS.indexOf(clean[i++])
      val c1 = B64_CHARS.indexOf(clean[i++])
      val ch2 = clean[i++]
      val ch3 = clean[i++]
      val c2 = if (ch2 == '=') 0 else B64_CHARS.indexOf(ch2)
      val c3 = if (ch3 == '=') 0 else B64_CHARS.indexOf(ch3)
      if (c0 < 0 || c1 < 0 || (ch2 != '=' && c2 < 0) || (ch3 != '=' && c3 < 0)) return ByteArray(0)

      val triple = (c0 shl 18) or (c1 shl 12) or (c2 shl 6) or c3
      if (outIdx < out.size) out[outIdx++] = ((triple ushr 16) and 0xFF).toByte()
      if (outIdx < out.size) out[outIdx++] = ((triple ushr 8) and 0xFF).toByte()
      if (outIdx < out.size) out[outIdx++] = (triple and 0xFF).toByte()
    }
    return out
  }

  fun generateSaltBase64(): String {
    val bytes = ByteArray(16)
    SecureRandom().nextBytes(bytes)
    return encodeBase64(bytes)
  }

  fun hashPasscode(passcode: String, saltBase64: String): String {
    val salt = decodeBase64(saltBase64)
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(salt)
    digest.update(passcode.toByteArray(Charsets.UTF_8))
    return encodeBase64(digest.digest())
  }

  fun verify(passcode: String, saltBase64: String, expectedHashBase64: String): Boolean {
    if (passcode.isEmpty() || saltBase64.isEmpty() || expectedHashBase64.isEmpty()) return false
    val candidate = hashPasscode(passcode, saltBase64).toByteArray(Charsets.UTF_8)
    val expected = expectedHashBase64.toByteArray(Charsets.UTF_8)
    return MessageDigest.isEqual(candidate, expected)
  }
}

/**
 * Clean abstraction prepared for future optional cloud backup/sync integration.
 */
interface CloudSyncProvider {
  val providerName: String
  val isConfigured: Boolean
  suspend fun syncUp(snapshotJson: String): Result<Unit>
}

class LocalOnlyCloudSyncProvider : CloudSyncProvider {
  override val providerName: String = "Local Save Active (Cloud Hook Ready)"
  override val isConfigured: Boolean = false

  override suspend fun syncUp(snapshotJson: String): Result<Unit> {
    return Result.success(Unit)
  }
}

sealed class PhotoUploadResult {
  data class Success(val dataUrl: String) : PhotoUploadResult()
  data class Error(val message: String) : PhotoUploadResult()
}

object ImageUploadValidator {
  const val MAX_IMAGE_BYTES = 5L * 1024L * 1024L // 5 MB
  val ALLOWED_MIME_TYPES = setOf("image/jpeg", "image/jpg", "image/png", "image/webp")

  fun isAllowedMime(mime: String?): Boolean {
    if (mime.isNullOrBlank()) return true // Content URI without MIME reported falls back to BitmapFactory validation
    return ALLOWED_MIME_TYPES.contains(mime.lowercase())
  }

  fun isAllowedSize(byteSize: Long): Boolean {
    return byteSize <= 0L || byteSize <= MAX_IMAGE_BYTES
  }
}

class CityLifeRepository(private val context: Context) {
  private val prefs = context.getSharedPreferences("city_life_2d_prefs", Context.MODE_PRIVATE)
  private val photoDir = File(context.filesDir, "custom_photos").apply { mkdirs() }
  val cloudSyncProvider: CloudSyncProvider = LocalOnlyCloudSyncProvider()

  fun saveGameStateJson(json: String) {
    prefs.edit().putString("game_state_json", json).apply()
  }

  fun loadGameStateJson(): String {
    return prefs.getString("game_state_json", "") ?: ""
  }

  fun saveDraftConfigJson(json: String) {
    prefs.edit().putString("owner_draft_config_json", json).apply()
  }

  fun loadDraftConfigJson(): String {
    return prefs.getString("owner_draft_config_json", "") ?: ""
  }

  fun savePublishedConfigJson(json: String) {
    prefs.edit().putString("owner_published_config_json", json).apply()
  }

  fun loadPublishedConfigJson(): String {
    return prefs.getString("owner_published_config_json", "") ?: ""
  }

  fun saveOwnerHistory(history: List<OwnerConfigSnapshotDto>) {
    val trimmed = history.take(10)
    prefs.edit().putString("owner_history_json", GameSnapshot.snapshotListAdapter.toJson(trimmed)).apply()
  }

  fun loadOwnerHistory(): List<OwnerConfigSnapshotDto> {
    val raw = prefs.getString("owner_history_json", "") ?: ""
    if (raw.isBlank()) return emptyList()
    return try {
      GameSnapshot.snapshotListAdapter.fromJson(raw) ?: emptyList()
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun exportBackupJson(config: OwnerConfigDto): String {
    return config.normalized(false).toJson()
  }

  fun parseBackupJson(json: String): Result<OwnerConfigDto> {
    val parsed = OwnerConfigDto.fromJson(json.trim())
      ?: return Result.failure(IllegalArgumentException("Invalid configuration JSON format."))
    return Result.success(parsed)
  }

  fun isOwnerPasscodeSet(): Boolean {
    val hash = prefs.getString("owner_pass_hash", null)
    val salt = prefs.getString("owner_pass_salt", null)
    return !hash.isNullOrBlank() && !salt.isNullOrBlank()
  }

  fun getOwnerSaltAndHash(): Pair<String, String>? {
    val salt = prefs.getString("owner_pass_salt", null) ?: return null
    val hash = prefs.getString("owner_pass_hash", null) ?: return null
    return salt to hash
  }

  fun applySyncedOwnerPasscode(salt: String, hash: String) {
    if (salt.isBlank() || hash.isBlank()) return
    prefs.edit()
      .putString("owner_pass_salt", salt)
      .putString("owner_pass_hash", hash)
      .apply()
  }

  fun setOwnerPasscode(passcode: String): Pair<String, String>? {
    val trimmed = passcode.trim()
    if (trimmed.length < 4) return null
    val salt = PasscodeSecurity.generateSaltBase64()
    val hash = PasscodeSecurity.hashPasscode(trimmed, salt)
    prefs.edit()
      .putString("owner_pass_salt", salt)
      .putString("owner_pass_hash", hash)
      .apply()
    return salt to hash
  }

  fun verifyOwnerPasscode(passcode: String): Boolean {
    val salt = prefs.getString("owner_pass_salt", null) ?: return false
    val hash = prefs.getString("owner_pass_hash", null) ?: return false
    return PasscodeSecurity.verify(passcode.trim(), salt, hash)
  }

  fun changeOwnerPasscode(currentPasscode: String, newPasscode: String): Pair<String, String>? {
    if (!verifyOwnerPasscode(currentPasscode)) return null
    return setOwnerPasscode(newPasscode)
  }

  suspend fun processAndSavePhoto(
    uri: Uri,
    key: String,
    maxWidth: Int,
    maxHeight: Int,
    losslessPng: Boolean = false,
  ): PhotoUploadResult =
    withContext(Dispatchers.IO) {
      try {
        val mime = context.contentResolver.getType(uri)
        if (!ImageUploadValidator.isAllowedMime(mime)) {
          return@withContext PhotoUploadResult.Error("Unsupported image format. Please choose JPG, PNG, or WebP.")
        }

        val rawBytes =
          context.contentResolver.openInputStream(uri)?.use { stream ->
            stream.readBytes()
          } ?: return@withContext PhotoUploadResult.Error("Unable to read selected image file.")

        if (rawBytes.isEmpty()) {
          return@withContext PhotoUploadResult.Error("Selected image file is empty.")
        }
        if (!ImageUploadValidator.isAllowedSize(rawBytes.size.toLong())) {
          return@withContext PhotoUploadResult.Error("Image exceeds 5 MB upload limit. Please pick a smaller file.")
        }

        val rawBitmap = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
          ?: return@withContext PhotoUploadResult.Error("File could not be decoded as a valid image.")

        if (rawBitmap.width < 16 || rawBitmap.height < 16) {
          rawBitmap.recycle()
          return@withContext PhotoUploadResult.Error("Image resolution is too small (min 16x16).")
        }

        val scaled = scaleBitmapDown(rawBitmap, maxWidth, maxHeight)
        if (scaled !== rawBitmap) rawBitmap.recycle()

        val outBytes = ByteArrayOutputStream()
        if (losslessPng) {
          scaled.compress(Bitmap.CompressFormat.PNG, 100, outBytes)
        } else {
          scaled.compress(Bitmap.CompressFormat.JPEG, 92, outBytes)
        }
        scaled.recycle()

        clearSavedPhoto(key)
        val bytes = outBytes.toByteArray()
        val ext = if (losslessPng) "png" else "jpg"
        val dataPrefix = if (losslessPng) "data:image/png;base64," else "data:image/jpeg;base64,"
        File(photoDir, "$key.$ext").writeBytes(bytes)
        PhotoUploadResult.Success(dataPrefix + Base64.encodeToString(bytes, Base64.NO_WRAP))
      } catch (e: Exception) {
        PhotoUploadResult.Error(e.message ?: "Image processing failed.")
      }
    }

  suspend fun loadSavedPhotoDataUrl(key: String): String? =
    withContext(Dispatchers.IO) {
      val pngFile = File(photoDir, "$key.png")
      val jpgFile = File(photoDir, "$key.jpg")
      val (f, mime) = when {
        pngFile.exists() -> pngFile to "image/png"
        jpgFile.exists() -> jpgFile to "image/jpeg"
        else -> return@withContext null
      }
      try {
        val bytes = f.readBytes()
        "data:$mime;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
      } catch (_: Exception) {
        null
      }
    }

  suspend fun listSavedPhotoKeys(): List<String> =
    withContext(Dispatchers.IO) {
      photoDir.listFiles()
        ?.filter { it.isFile && (it.name.endsWith(".jpg") || it.name.endsWith(".png")) }
        ?.map { it.nameWithoutExtension }
        ?.distinct()
        ?: emptyList()
    }

  suspend fun clearSavedPhoto(key: String) =
    withContext(Dispatchers.IO) {
      val jpg = File(photoDir, "$key.jpg")
      val png = File(photoDir, "$key.png")
      if (jpg.exists()) jpg.delete()
      if (png.exists()) png.delete()
    }

  private fun scaleBitmapDown(src: Bitmap, maxW: Int, maxH: Int): Bitmap {
    val ratio = minOf(maxW.toFloat() / src.width, maxH.toFloat() / src.height, 1f)
    if (ratio >= 1f) return src
    val nw = (src.width * ratio).toInt().coerceAtLeast(1)
    val nh = (src.height * ratio).toInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(src, nw, nh, true)
  }
}
