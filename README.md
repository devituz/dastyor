# Dastyor

Claude shu dastur orqali Mac'dagi dasturlarni ishlatadi: oynani o'qiydi, tugmani bosadi, matn yozadi. Har bir qadam
ekrandagi panelda ko'rinib turadi, xavfli qadam esa sizdan ruxsat so'raydi.

Dastyor'ning o'z sun'iy intellekti yo'q. Vazifani Claude'ga aytasiz, u qadamlarni Dastyor'ga yuboradi.

## Nimalarga ishonsa bo'ladi

- **Internetga ulanmaydi.** Reklama, statistika, avtomatik yangilanish va AI kompaniyalariga ulanish yo'q. Dastyor faqat
  shu Mac ichida, `127.0.0.1` orqali Claude bilan gaplashadi va har safar maxfiy kalitni tekshiradi.
- **Xavfli qadamdan oldin so'raydi.** Yuborish, o'chirish, to'lash, sotib olish, parol kabi so'zlarni o'zbekcha, ruscha
  va inglizcha taniydi. Bu taxminiy tekshiruv: hammasini so'rasin desangiz, sozlamada "Har qadamda so'rash"ni yoqing.
- **Darrov to'xtaydi.** `Esc` tugmasi ikki marta bosilsa, ish tugaydi. Sichqonchani qimirlatsangiz, pauza bo'ladi.
- **Ekrandagi matnni logga yozmaydi.**

Claude ko'rgan ekran matni va rasmi Claude'ga, ya'ni Anthropic'ga boradi: usiz u ishlay olmaydi. Parol, karta raqami va
SMS kodni hech qachon Dastyor orqali kiritmang, ularni o'zingiz yozing.

Kodning qaysi joyi qanday tekshirilgani [SECURITY-REVIEW.md](SECURITY-REVIEW.md) faylida.

## O'rnatish

Kerak: macOS 14 yoki yangiroq, Xcode Command Line Tools, Rust, Node.js 22, [uv](https://docs.astral.sh/uv/).

```bash
scripts/build-app.sh --install
```

Keyin:

1. `/Applications/Dastyor.app` ni oching.
2. System Settings → Privacy & Security bo'limida **Dastyor Helper**'ga Accessibility va Screen Recording ruxsatini
   bering.
3. Claude Code'ga ulang:

```bash
claude mcp add dastyor -s user -- /Applications/Dastyor.app/Contents/MacOS/dastyor --mcp --tools drive
```

Endi Claude'ga "Kalkulyatorda 125 × 8 ni hisobla" deb yozib ko'ring. Mac ekrani qulflangan bo'lsa, ishlamaydi: macOS
qulf paytida oynalarni ko'rsatmaydi.

## Tuzilishi

| Papka | Ichida |
|---|---|
| `src-tauri/` | Dasturning o'zi (Rust): panel, sozlamalar, Claude bilan aloqa |
| `src/` | Oynalar (TypeScript) |
| `bridge/` | Har qadamni tekshiradigan qism (Python): ruxsat so'rash, pauza, to'xtatish, MCP server |
| `engine/` | Ekranni o'qiydigan va bosadigan qism (Swift, Rust, Python) |
| `scripts/` | Yig'ish va qadoqlash |

Sinovlar:

```bash
npm test
```

```bash
cd src-tauri && cargo test
```

```bash
cd bridge && uv run --extra dev pytest
```

## Litsenziya

Apache License 2.0. Dastyor [openSkydive](https://github.com/ThinkFlowLab/openSkydive) va
[openJiuwen computer-use](https://github.com/openJiuwen-ai/computer-use) kodidan o'zgartirib yasalgan, ularning mualliflari
bilan aloqasi yo'q. Nima o'zgargani [NOTICE](NOTICE) faylida.
