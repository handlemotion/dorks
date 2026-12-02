// workerd's generated types name ECDH's peer key `$public` (a generator quirk); the runtime and the WebCrypto standard take `public`,
// which @dorks/shared's cloudExport.ts (move-to-cloud sealing) uses.
interface SubtleCryptoDeriveKeyAlgorithm {
  public?: CryptoKey;
}
