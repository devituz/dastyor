# Xavfsizlik tekshiruvi

Sana: 2026-yil 25-dekabr. Tekshirgan: Claude (Opus 5.6), kodni o'qib va qidirib. Bu mustaqil audit emas va 100% kafolat
bermaydi: pastda nima o'qilmagani ham yozilgan.

## Nima topildi

| Savol | Javob | Qayerda |
|---|---|---|
| Internetga ma'lumot yuboradimi? | O'z kodida internet manzili yo'q. Faqat `127.0.0.1` va shu Mac ichidagi Unix socket'lar ishlatiladi. Mac uchun yig'ilganda veb-mijoz kutubxonasi ham kirmaydi. | `src-tauri/src/remote.rs`, `one_copy.rs`, `engine/os_adapter/macos/Sources` |
| Kim buyruq bera oladi? | Shu Mac'da sizning nomingizdan ishlaydigan va `mcp.json` ichidagi kalitni o'qiy oladigan dastur. Sozlamada "Claude ulanishi"ni o'chirsangiz, hech kim. | `src-tauri/src/remote.rs` |
| Tugmalarni yozib oladimi? | Yo'q. Bitta `CGEvent` kuzatuvchisi bor: u faqat sichqoncha oynaga kirgani va undan chiqqanini ko'radi (8 va 9-turdagi hodisalar), klaviaturani emas. | `NativeWindowTrackingRegion.swift` |
| Ekran matni diskka yoziladimi? | Yo'q. Asl dvigatel oddiy matnli jurnal yozar edi, bu o'chirildi. Uni faqat `COMPUTER_USE_LOG_DIR` yoqadi. | `engine/interface_adapter/mcp/diagnostics.py` |
| Clipboard'ga tegadimi? | Ha, matn qo'yish uchun. Keyin eski matnni qaytaradi. | `engine/os_adapter/macos/Sources` |
| Yig'ishda nima yuklanadi? | npm, Cargo va Python paketlari (qulflangan versiya va hash bilan), Rust, Python va Unicode jadvallari (hash bilan). | `package-lock.json`, `Cargo.lock`, `scripts/runtime-requirements.txt`, `build_unicode.py` |

## Bilib qo'yish kerak

- **Agent yuborgan Python kodi Mac'da ishlaydi.** Dasturning ishlash usuli shu. `bridge/dastyor_bridge/code_check.py`
  fayl, tarmoq va jarayon ochadigan kodni rad etadi, lekin bu to'liq qamoqxona (sandbox) emas. Shuning uchun Dastyor'ga
  faqat o'zingiz ishonadigan agentni ulang.
- **Ruxsat so'rash so'zlarga qarab ishlaydi.** Tugmada kutilmagan so'z yozilgan bo'lsa, so'ramay o'tishi mumkin.
- **Nomsiz joyni bosish.** Tugmalari rasm qilib chizilgan sahifada nuqtaning nomi bo'lmaydi, shuning uchun bitta bosish
  so'ramay o'tadi, u pullik tugma bo'lsa ham. `bridge/tests` ichidagi ikki "kutilgan xato" sinovi shuni ko'rsatadi.
- **Nomi o'zgargan tugma.** Dastyor tugmaning oxirgi o'qilgan nomiga qaraydi. O'qilgandan keyin nom o'zgarsa, buni
  sezmasligi mumkin.
- **Ekranda ko'ringan narsa agentga boradi.** Maxfiy oynalarni yopib qo'ying yoki "Maxfiy rejim"ni yoqing.
- **Dastur Apple tomonidan tasdiqlanmagan** (notarized emas). Uni o'zingiz yig'asiz, boshqalarga tarqatishdan oldin
  Apple Developer ID bilan imzolash kerak.
- Ikki dasturchi sozlamasi qolgan: `DASTYOR_BRIDGE_DIR` boshqa papkadagi kodni ishlatadi, `DASTYOR_RECORDING` panelni
  ekran rasmida ko'rsatadi.

## Nima o'chirildi

O'rnatilgan AI agentlar va ularning kalitlari, bulutli ovoz, mahalliy model, ovozli buyruqlar, avtomatik yangilanish,
dastur eslatmalari, Windows va Linux versiyalari, matnli jurnal, muhit o'zgaruvchilarining ortiqchasi
(masalan `SSH_AUTH_SOCK`).

## Nima o'qilmagan

- Swift fayllarining hammasi satrma-satr o'qilmagan: tarmoq, klaviatura, clipboard, fayl va jarayon joylari qidirib
  tekshirilgan.
- Tashqi kutubxonalar (npm, Cargo, PyPI) kodi o'qilmagan. Ular mashhur paketlar, versiyasi va hash'i qulflangan.
