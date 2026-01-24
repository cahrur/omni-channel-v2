# Omni Channel - WhatsApp Desktop Client

Aplikasi desktop WhatsApp client yang dibangun dengan Tauri 2 + React + TypeScript. Menggunakan library [whatsapp-rust](https://github.com/jlucaso1/whatsapp-rust) untuk koneksi native ke WhatsApp.

## Tech Stack

### Frontend
- **React 18** - UI Library
- **TypeScript** - Type-safe JavaScript
- **Vite** - Build tool & dev server
- **Tailwind CSS** - Utility-first CSS framework
- **shadcn/ui** - UI component library
- **Radix UI** - Headless UI primitives

### Backend (Tauri)
- **Tauri 2** - Desktop app framework
- **Rust** - Backend language
- **whatsapp-rust** - Native WhatsApp Web API client
- **SQLite** - Local database untuk session storage

## Fitur

- Login via QR Code (seperti WhatsApp Web)
- Kirim & terima pesan teks
- Kirim & terima media (gambar, video, audio, dokumen)
- Preview gambar dengan full resolution download
- Link preview dengan thumbnail
- Support grup & personal chat
- Tampilan nama kontak dari phonebook
- Real-time message sync

## Tipe Media yang Didukung

| Tipe | Ekstensi |
|------|----------|
| Image | jpg, jpeg, png, gif, webp |
| Video | mp4, mkv, avi, mov |
| Audio | mp3, ogg, wav, m4a |
| Document | pdf, doc, docx, xls, xlsx, ppt, pptx, txt, zip, rar |

## Prerequisites

- [Node.js](https://nodejs.org/) v18+
- [Rust](https://rustup.rs/) (latest stable)
- [Tauri CLI](https://tauri.app/start/prerequisites/)

## Instalasi

1. Clone repository
```bash
git clone <repo-url>
cd omni-channel
```

2. Install dependencies
```bash
npm install
```

3. Build & jalankan development
```bash
npm run tauri dev
```

4. Build untuk production
```bash
npm run tauri build
```

## Cara Pakai

1. **Jalankan aplikasi** - `npm run tauri dev`
2. **Scan QR Code** - Buka WhatsApp di HP, pilih "Linked Devices" > "Link a Device", scan QR yang muncul di aplikasi
3. **Tunggu sync** - Aplikasi akan sync chat history dari WhatsApp
4. **Mulai chat** - Pilih kontak dari daftar chat, ketik pesan dan kirim
5. **Kirim media** - Klik icon Paperclip, pilih file, file akan di-upload ke server WhatsApp dan dikirim

## Struktur Project

```
omni-channel/
├── src/                    # Frontend React
│   ├── components/         # React components
│   │   ├── ChatWindow.tsx  # Komponen chat utama
│   │   └── ui/             # shadcn/ui components
│   ├── App.tsx             # Main app component
│   └── main.tsx            # Entry point
├── src-tauri/              # Backend Rust/Tauri
│   ├── src/
│   │   └── lib.rs          # Main Rust logic (WhatsApp client)
│   ├── capabilities/       # Tauri permissions
│   └── Cargo.toml          # Rust dependencies
├── package.json            # Node dependencies
└── vite.config.ts          # Vite configuration
```

## Environment Variables (Opsional)

Buat file `.env` di root project jika ingin menggunakan WapiSender untuk OTP:

```env
WAPISENDER_API_KEY=your_api_key
WAPISENDER_DEVICE_KEY=your_device_key
```

## License

MIT
