# FAKE.NET Billing and Office ISP

Billing standalone ISP/RT-RW Net berbasis Node.js untuk operasional pelanggan PPP-DHCP, Hotspot voucher, tagihan, monitoring, payment gateway, Whatsapp Gateway, GenieACS, aset, inventaris, dan laporan.

Data runtime tidak disertakan ke repository. Folder `data/` diabaikan oleh Git kecuali `.gitkeep`, sehingga data dev/produksi tidak ikut terupload.

Pencarian username FreeRADIUS PostgreSQL mempertahankan identitas persis, termasuk
tanda petik, huruf besar/kecil, spasi dan karakter `=`. Installer/updater memasang
query grup dengan parameter heksadesimal dan escaping native, tanpa mengganti
password, mengaktifkan akun nonaktif atau memindahkan konfigurasi antar instalasi.
Konfigurasi divalidasi sebelum FreeRADIUS dimuat ulang. Query kustom yang tidak
dikenali ditahan untuk pemeriksaan; sesi pelanggan tidak dikick oleh patch ini.

## Quick Install

### Kelengkapan Paket

Installer dan updater menggunakan manifest rilis yang sama, termasuk modul portal,
aset browser, mesin speedtest beserta lisensinya, dan 26 Virtual Parameters.
Paket yang tidak lengkap ditolak sebelum aktivasi. Dependency runtime diperiksa
bersama lockfile; konfigurasi, akun, parameter vendor dan tampilan ACS existing
tidak diganti dengan konfigurasi instalasi lain.

Speedtest WifiKu tersedia melalui **GenieACS > Setting > WifiKu > Aktifkan
Speedtest**, default **nonaktif**. Pilihan yang sudah disimpan tetap berlaku saat
update. Tes berjalan dari HP/komputer pelanggan, dengan tujuan server billing
instalasi tersebut atau Cloudflare Edge. Akses melalui tunnel juga mengukur jalur
tunnel, bukan hanya jaringan ISP. Tidak ada pembatas Mbps; batas durasi, ukuran
transfer dan konkurensi tetap melindungi server. Fitur ini tidak memerlukan
service tambahan atau tugas diagnostik modem. Satu hasil terakhir disimpan per
pelanggan di browser dan diganti setelah tes berikutnya berhasil.

Jadwal penerbitan invoice bernilai **0** berarti otomatisasi penerbitan invoice
dan pengiriman invoice tertunda belum berjalan. Pengaturan reminder/isolir tetap
mengikuti nilainya masing-masing. Jadwal nonnol dan penahanan migrasi yang sudah
disimpan tidak diubah oleh pembaruan.

Gunakan VM/VPS baru **Ubuntu 24.04 LTS atau Debian 12**, berbasis systemd. Hanya dua versi OS tersebut yang didukung untuk install, repair dan update. Jalankan semua perintah sebagai `root`.

### Ubuntu/Debian

```bash
apt update
apt install -y ca-certificates git curl
cd /root
git clone https://github.com/fakehotspot12/FAKE.NET-BILLING.git
cd FAKE.NET-BILLING
bash install.sh preflight
bash install.sh
```

Untuk VM kecil atau jika sudah memakai GenieACS existing, jalankan instalasi ringan:

```bash
INSTALL_GENIEACS=0 bash install.sh
```

Setelah installer selesai, buka:

```text
http://IP-SERVER:8891
```

Login awal:

```text
username: admin
password: lihat output akhir installer
```

Installer membuat password admin acak pada instalasi baru dan menyimpannya di `/etc/fakenet-billing.env` dengan izin root-only. Segera ubah password admin setelah berhasil login.

Port bawaan:

```text
Billing admin : http://IP-SERVER:8891
Web isolir    : http://IP-SERVER:8892/isolir
Beli voucher  : http://IP-SERVER:8893/voucher
WifiKu        : http://IP-SERVER:8894/wifiku
WAHA lokal    : 127.0.0.1:8895
GenieACS CWMP : http://IP-SERVER:7547
GenieACS NBI  : 127.0.0.1:7557
GenieACS UI   : http://IP-SERVER:3001
```

Pada instalasi baru, login web GenieACS memakai akun awal billing yang sama:
`admin` dengan password acak yang ditampilkan pada akhir installer. Tidak ada
password web ACS tetap yang berlaku untuk semua instalasi. Perubahan password
setelah instalasi dikelola masing-masing; ini bukan sinkronisasi password akun.
ACS existing tetap menggunakan akunnya sendiri dan tidak direset.
Autentikasi Inform CPE tetap terpisah, yaitu `admin` / `1sampai10`.
Ubah kredensial awal dan batasi akses UI melalui firewall/VPN atau HTTPS.

Cek status service:

```bash
fakenet-billing-stack status
```

Restart semua service:

```bash
fakenet-billing-stack restart
fakenet-billing-stack restart-app
```

Update aplikasi:

```bash
fakenet-billing-stack update
fakenet-billing-stack clear-update-lock
```

Repair konfigurasi service/FreeRADIUS tanpa hapus data:

```bash
cd /root/FAKE.NET-BILLING
sudo bash install.sh repair
```

Uninstall total:

```bash
cd /root/FAKE.NET-BILLING
sudo bash install.sh uninstall
```

Hal yang perlu diatur setelah install:

- Aktivasi aplikasi melalui halaman aktivasi jika diminta.
- Ubah password admin.
- Isi data usaha, logo, dan subdomain publik jika dipakai.
- Tambahkan NAS, secret Radius, SNMP community, dan profile layanan.
- Atur Payment Gateway.
- Aktifkan dan scan Whatsapp Gateway dari menu aplikasi jika ingin memakai pengiriman WA. Pada instalasi baru, gateway WA sengaja default `disable` sampai owner mengaktifkannya.
- Buat rule MikroTik untuk Radius, isolir, dan redirect web isolir sesuai kebutuhan jaringan.

Installer juga menyiapkan Tesseract OCR untuk pembacaan Nomor KTP dari foto pelanggan. Jika paket OCR belum tersedia, pastikan repository Ubuntu/Debian aktif lalu jalankan `sudo bash install.sh repair`.

## Fitur Utama

- Dashboard keuangan, tagihan, PPP-DHCP users, Hotspot users, dan traffic NAS.
- Radius PPP-DHCP dan Hotspot: user, profile, session, import/export, generate voucher, kick session, isolir/aktif/terminate.
- Billing mandiri: invoice otomatis/manual, reminder, bayar, rollback, PDF kuitansi, laporan harian/bulanan.
- Voucher Hotspot online: order dari login page, pembayaran QRIS, generate voucher otomatis setelah paid, dan cetak voucher batch.
- Payment Gateway terpusat untuk paket bulanan dan voucher. Provider awal: Tripay, struktur siap untuk provider lain.
- Whatsapp Gateway API memakai WAHA lokal: template, pesan terkirim, resend, broadcast, dan notifikasi tagihan/voucher.
- Monitoring: NAS, pelanggan online, tagihan pelanggan, member, dan GenieACS.
- GenieACS lokal: manajemen ONU, redaman, suhu, status perangkat, provisioning WAN, binding LAN/SSID, pengaturan WiFi, reboot, dan portal WifiKu.
- Portal publik:
  - Isolir untuk pelanggan yang ditangguhkan.
  - Voucher untuk pembelian voucher Hotspot.
  - WifiKu untuk pelanggan melihat usage bulanan, redaman, ganti SSID/password, dan reboot ONU jika GenieACS aktif.
- Manajemen aset, inventaris, stok, mutasi stok, notifikasi stok/aset bermasalah.
- Role user: admin, sekretaris, owner, finance, teknisi, NOC, collector, reseller voucher, viewer.
  Sekretaris adalah administrator kedua dengan seluruh izin Admin, termasuk
  pengelolaan pengguna, pengaturan, pembayaran, dan perangkat. Nama role dan
  identitas pelaku di audit tetap Sekretaris, bukan diganti menjadi Admin.
- Backup/restore dan update aplikasi dari menu Pengaturan.

## Tampilan Aplikasi

Screenshot berikut memakai data yang disamarkan untuk dokumentasi publik.

| Dashboard | Pelanggan Online |
| --- | --- |
| ![Dashboard FAKE.NET Billing](docs/screenshots/dashboard.png) | ![Monitoring Pelanggan Online](docs/screenshots/monitoring-pelanggan-online.png) |

| Radius PPP-DHCP | Hotspot Voucher |
| --- | --- |
| ![Radius PPP-DHCP](docs/screenshots/radius-ppp-dhcp.png) | ![Radius Hotspot Voucher](docs/screenshots/radius-hotspot.png) |

| Member | Tagihan Pelanggan |
| --- | --- |
| ![Monitoring Member](docs/screenshots/monitoring-member.png) | ![Monitoring Tagihan Pelanggan](docs/screenshots/monitoring-tagihan-pelanggan.png) |

| Statistik | GenieACS |
| --- | --- |
| ![Laporan Statistik](docs/screenshots/laporan-statistik.png) | ![GenieACS](docs/screenshots/genieacs.png) |

| Whatsapp Gateway | Payment Gateway |
| --- | --- |
| ![Whatsapp Gateway](docs/screenshots/whatsapp-gateway.png) | ![Payment Gateway](docs/screenshots/payment-gateway.png) |

| Mobile Dashboard |
| --- |
| ![Mobile Dashboard](docs/screenshots/mobile-dashboard.png) |

## Member PPP-DHCP

Member PPP-DHCP digunakan untuk pelanggan bulanan seperti PPPoE dan DHCP yang ditagihkan secara periodik. Data pelanggan dibuat dari wizard akun, member, payment, dan review sehingga informasi teknis internet, identitas pelanggan, nomor Whatsapp, alamat, titik lokasi peta, foto rumah, profile layanan, NAS, serta detail pembayaran tersimpan dalam satu alur.

Saat user PPP-DHCP dibuat, aplikasi dapat sekaligus membuat data member dengan ID pelanggan otomatis. Profile PPP-DHCP menyimpan harga paket, mode billing, VAT, diskon, dan parameter bandwidth atau link ke profile Mikrotik. Data autentikasi dan session menggunakan FreeRADIUS, sehingga status online/offline, kick session, suspend, aktif kembali, dan terminated tidak hanya tampil di aplikasi tetapi juga terkait dengan backend Radius.

Alur operasional member PPP-DHCP:

1. Admin, NOC, teknisi, collector, atau role yang diberi izin membuat atau mengubah user PPP-DHCP sesuai kewenangannya.
2. Sistem menyimpan data akun internet, data kontak member, detail pembayaran, dan profile layanan.
3. Invoice dapat dibuat otomatis sesuai billing setting atau manual dari menu tagihan.
4. Reminder tagihan dikirim melalui Whatsapp Gateway berdasarkan template yang bisa diatur.
5. Pembayaran bisa dicatat manual oleh user berwenang atau diterima otomatis dari payment gateway.
6. Jika invoice sudah paid, pelanggan tetap aktif dan tidak ikut proses isolir.
7. Jika melewati jatuh tempo sesuai pengaturan, sistem dapat melakukan isolir otomatis dan mengirim notifikasi.
8. Pelanggan yang sudah membayar setelah isolir dapat diaktifkan kembali, termasuk trigger session/COA Radius bila tersedia.

Data lokasi pelanggan dapat disimpan dari izin lokasi browser atau ditandai manual pada peta. Foto rumah pelanggan disimpan sebagai referensi lapangan agar teknisi, NOC, dan collector lebih mudah menemukan titik pemasangan, memverifikasi pelanggan pindah alamat, atau melengkapi data saat kunjungan. Foto otomatis dioptimalkan ke WEBP, dideduplikasi, dan file yang tidak lagi digunakan dibersihkan setelah masa aman. Di menu Member, data kontak, alamat, peta, foto rumah, detail internet, dan invoice dibuat mudah ditinjau tanpa membuka banyak halaman.

Untuk pendataan pelanggan baru, foto KTP dapat diupload oleh role yang berwenang seperti admin atau teknisi. Aplikasi akan mencoba membaca NIK menggunakan OCR lokal, lalu mengisi field Nomor KTP otomatis jika terbaca. Foto KTP disimpan di storage privat aplikasi dan tidak diekspos sebagai file publik, sehingga tetap bisa dipakai untuk verifikasi administrasi tanpa bercampur dengan asset web.

Status **Data Valid** member hanya memeriksa nama pelanggan, alamat, koordinat
yang valid dan bukan nol, serta foto rumah. Nama di KTP, nomor KTP dan foto KTP
tidak menjadi syarat atau item checklist validasi. Field KTP, OCR dan unggahannya
tetap tersedia bagi petugas berwenang tanpa menghapus arsip yang sudah ada.

Monitoring member PPP-DHCP memuat status pelanggan, status pembayaran, NAS, kontak, alamat, invoice, serta data pendukung untuk pekerjaan lapangan. Portal WifiKu dapat digunakan pelanggan untuk melihat pemakaian bulanan, redaman, dan aksi perangkat jika integrasi GenieACS aktif.

### Booster Dan Pengunci Profil NAS

Booster tersedia pada form tambah/edit user PPP-DHCP, default nonaktif. Pilih
profil booster yang aktif dan tertaut ke profil MikroTik pada NAS tujuan.
Profil teknis dan pool mengikuti booster; paket utama, harga, diskon, add-on,
dan invoice tidak ikut berubah. Kosongkan IP statis bila ingin mengikuti pool
booster. Isolir, terminated, dan akun nonaktif tetap mengikuti aturan billing.

Pada profil PPP-DHCP maupun Hotspot, NAS dapat dibatasi agar form user hanya
menawarkan profil yang sesuai. Profil tanpa pengunci tetap untuk semua NAS.
Pengunci baru tidak memutus koneksi pelanggan lama; validasi berlaku ketika
membuat user atau mengubah penetapan profil/NAS. Perubahan pengunci NAS saja
tidak mengganti harga khusus pelanggan.

## Metode Pembayaran Member

Billing member memakai kombinasi `Payment Type` dan `Billing Period`. Pilihan periode billing dibatasi berdasarkan tipe pembayaran agar skema tagihan tidak rancu.

| Payment Type | Billing Period | Sumber jatuh tempo | Cara kerja invoice | Cocok untuk |
| --- | --- | --- | --- | --- |
| Postpaid | Fixed Date | Tanggal jatuh tempo milik member, biasanya mengikuti tanggal aktif/pasang pelanggan. | Pelanggan memakai layanan lebih dulu. Invoice dibuat sesuai tanggal member tersebut, lalu pembayaran dicatat manual atau otomatis dari payment gateway. | Pelanggan bulanan yang tanggal tagihannya berbeda-beda mengikuti tanggal pasang. |
| Postpaid | Billing Cycle | Tanggal global `Due date postpaid` di `Radius > Setting > Billing Setting`. | Semua pelanggan cycle ditarik ke tanggal jatuh tempo yang sama. Jika pelanggan aktif sebelum/sesudah tanggal cycle, invoice pertama dapat prorata, lalu periode berikutnya full bulanan. | ISP yang ingin semua tagihan jatuh pada tanggal seragam, misalnya tanggal 10 atau 15 setiap bulan. |
| Prepaid | Fixed Date | Tanggal jatuh tempo milik member. | Pelanggan bayar dulu untuk periode tanggal tetap. Jika invoice awal `Unpaid`, layanan belum dianggap aman sampai pembayaran dicatat `Paid`. | Pelanggan prabayar yang tetap memakai tanggal jatuh tempo tertentu. |
| Prepaid | Renewal | Masa aktif/expired terakhir pelanggan, lalu diperpanjang setelah pembayaran berikutnya. | Pelanggan bayar dulu, lalu masa aktif diperbarui dari periode renewal. Tidak memakai tanggal cycle global. | Skema prabayar berbasis perpanjangan masa aktif, mirip voucher/langganan yang diperpanjang ketika bayar. |

Kombinasi yang tidak sesuai tidak digunakan. `Postpaid + Renewal` dan `Prepaid + Billing Cycle` akan dinormalisasi ke `Fixed Date` agar data tetap aman dan invoice tidak dibuat dengan aturan yang salah.

### Billing Cycle dan Prorata

Untuk `Postpaid + Billing Cycle`, tanggal jatuh tempo mengikuti pengaturan `Due date postpaid` di menu `Radius > Setting > Billing Setting`. Jika pelanggan baru aktif sebelum atau sesudah tanggal cycle, invoice pertama dihitung prorata dari `Active Date` sampai tanggal jatuh tempo cycle pertama. Setelah invoice pertama, tagihan berikutnya kembali normal full bulanan.

Contoh:

```text
Harga paket       : Rp150.000
Active Date       : 20/07/2026
Billing Cycle     : tanggal 15
Jatuh tempo awal  : 15/08/2026
Jumlah hari       : 27 hari
Tagihan awal      : Rp150.000 x 27 / 30 = Rp135.000
```

Invoice berikutnya setelah periode prorata akan memakai nominal full `Rp150.000` per bulan, kecuali ada VAT/PPN atau diskon pada data member. Jika VAT/PPN dan diskon diisi, aplikasi menghitungnya dari subtotal tagihan periode tersebut, termasuk subtotal prorata.

### Billing Setting

Field tanggal di Billing Setting berfungsi sebagai berikut:

- `Due date postpaid`: tanggal jatuh tempo global untuk `Postpaid + Billing Cycle`.
- `Generate invoice sebelum tempo`: jumlah hari sebelum jatuh tempo saat invoice otomatis mulai dibuat. Nilai `1` berarti H-1, nilai `0` berarti tepat hari jatuh tempo.
- `Reminder sebelum tempo`: jumlah hari sebelum jatuh tempo untuk mengirim pengingat Whatsapp. Nilai `0` berarti reminder otomatis dimatikan.
- `Grace suspend setelah tempo`: masa tenggang setelah jatuh tempo sebelum pelanggan diisolir otomatis. Nilai `0` berarti auto isolir karena telat bayar dimatikan.
- `Terminate otomatis setelah isolir`: jumlah hari sejak isolir otomatis sebelum akun PPP-DHCP diubah menjadi terminated. Nilai `0` adalah default: pelanggan tetap isolir dan invoice periode berikutnya terus diterbitkan.
- `Jam kirim invoice/reminder`: jam pengiriman WA invoice terbit dan reminder otomatis. Default `08:00` agar pelanggan menerima pesan pada jam aktif kerja.
- `Jam isolir otomatis`: jam eksekusi isolir otomatis setelah masa tenggang terpenuhi. Default `13:30` agar isolir tidak berjalan tengah malam dan admin masih siap menangani konfirmasi.

Invoice otomatis dibuat per pelanggan sesuai tanggal jatuh temponya masing-masing. Untuk pelanggan prorata Billing Cycle, invoice pertama tidak dibuat sebelum `Active Date`, meskipun window generate invoice sudah masuk H-minus jatuh tempo.

Jika batas terminate diisi lebih dari `0`, hanya isolir yang dibuat sistem karena tunggakan yang dapat berubah otomatis menjadi terminated. Isolir manual oleh admin tidak ikut diproses. Setelah terminated, invoice baru berhenti dibuat tetapi invoice terakhir yang belum lunas tetap tersimpan dan dapat dibayar. PPP-DHCP terminated tetap diarahkan ke profile/group isolir Radius agar halaman isolir dan tombol pembayaran dapat diakses. Terminated otomatis karena billing dapat aktif kembali setelah seluruh tunggakan lunas; terminated manual tetap memerlukan aktivasi admin. Voucher Hotspot terminated tetap diblokir dan tidak mendapatkan akses portal.

Ketika pelanggan PPP-DHCP kembali aktif dari terminated, `Next Invoice` otomatis diarahkan minimal ke bulan berikutnya dari tanggal aktivasi kembali. Tanggal jatuh tempo tetap mengikuti Fixed Date atau Billing Cycle yang sudah ditetapkan; jadwal yang sudah lebih jauh tidak dimundurkan. Tidak ada form tambahan atau prorata reaktivasi. Masa berhenti tidak dibuatkan invoice susulan, sedangkan invoice dan pembayaran yang sudah ada tetap disimpan. Berlaku untuk pembayaran tunai, loket, transfer maupun online serta aktivasi manual. Isolir biasa tetap mengikuti aturan penagihan sebelumnya. Contoh: pelanggan jatuh tempo tanggal 25, aktif kembali tanggal 24 setelah terminated, maka tagihan berikutnya jatuh tempo tanggal 25 bulan berikutnya dan diterbitkan sesuai H-minus yang dikonfigurasi.

Pada `Radius > Setting`, field Rate Limit/Group MikroTik/IP Pool Isolir boleh dikosongkan. Jika semua field isolir kosong, akun yang berstatus isolir/terminated akan disinkronkan ke FreeRADIUS sebagai `Auth-Type := Reject` sehingga login ditolak. Jika ingin pelanggan tetap diarahkan ke web isolir, isi Group MikroTik atau IP Pool isolir sesuai profile/router yang sudah disiapkan.

### Janji Bayar

Fitur ini **nonaktif secara default**. Aktifkan `Aktifkan Janji Bayar` di `Radius > Setting > Billing Setting`, di sebelah pengaturan Merge Invoice. Setelah aktif, petugas yang berwenang dapat membuka tindakan Janji Bayar pada invoice belum lunas di Monitoring Tagihan Pelanggan; akses collector tetap mengikuti pelanggan/NAS yang diizinkan.

- Tanggal maksimal adalah satu bulan kalender dari jatuh tempo tunggakan tertua, bukan dari tanggal perubahan janji. Tanggal akhir bulan disesuaikan ke hari terakhir bulan berikutnya jika diperlukan.
- Contoh: jatuh tempo 25 Oktober, janji bayar 30 Oktober. Tagihan tercakup ditahan sampai akhir 30 Oktober. Jika masih belum dibayar, isolir diproses mulai 31 Oktober pada jam isolir otomatis yang diatur, tanpa tambahan masa tenggang.
- Tanggal, periode, nominal, dan status pembayaran invoice asli tetap. Invoice lain yang belum dicakup janji tetap mengikuti aturan billing biasa.
- Ringkasan di bawah Catatan menampilkan jadwal yang sudah tersimpan, bukan tanggal hari ini atau calon janji yang sedang dipilih. Tanpa janji, ringkasan mengikuti jatuh tempo dan masa tenggang normal; perubahan tanggal baru berlaku setelah Simpan.
- Jika pelanggan sudah isolir, simpan tanggal Janji Bayar terlebih dahulu lalu gunakan **Aktifkan Sementara**. Menyimpan janji tidak otomatis membuka isolir. Selama fitur Janji Bayar aktif, aktivasi sementara pelanggan mengikuti janji yang masih berlaku dan tidak membuat pengecualian isolir tanpa batas. Jika belum lunas, isolir kembali H+1 pada jam billing.
- Pengecualian isolir khusus yang sudah ditetapkan tetap diprioritaskan dan tidak diubah oleh update. Akun terminated/nonaktif memerlukan proses aktivasi tersendiri. Jika fitur Janji Bayar dinonaktifkan, mekanisme aktivasi manual sebelumnya tetap berlaku.
- Pembayaran menyelesaikan janji ketika seluruh tagihan tercakup sudah lunas. Pembatalan janji mengembalikan aturan isolir normal. Menonaktifkan fitur saat ada janji aktif memerlukan konfirmasi pembatalan.
- Riwayat janji tersimpan pada audit internal. Fitur memakai scheduler existing tanpa polling jaringan tambahan.

## Voucher Hotspot

Voucher Hotspot dirancang untuk operasional jual voucher harian/mingguan/bulanan tanpa input manual berulang. Admin atau reseller dapat membuat voucher satuan maupun batch dari profile Hotspot yang sudah memiliki harga, validity, quota, shared user, NAS, dan expired mode.

Alur voucher online:

1. Pelanggan membuka halaman beli voucher dari subdomain/port Voucher.
2. Pelanggan memilih paket voucher Hotspot yang tersedia.
3. Sistem membuat order dan mengarahkan pembayaran ke payment gateway.
4. Untuk voucher online, metode pembayaran dipatenkan ke QRIS.
5. Setelah payment gateway mengirim status paid ke webhook, sistem membuat voucher otomatis dengan format username sama dengan password.
6. Voucher dapat dikirim melalui Whatsapp Gateway jika notifikasi voucher diaktifkan.
7. Transaksi voucher paid masuk ke laporan voucher harian/bulanan dan pendapatan reseller sesuai role pembuat voucher.

Pada instalasi dengan beberapa NAS, tautan beli voucher di setiap captive portal wajib membawa NAS tujuan agar paket dan voucher tidak bercampur antar-NAS. Nilainya dapat memakai ID, nama, atau alamat NAS yang terdaftar, misalnya:

```text
http://IP-SERVER:8893/voucher?nas=NAS-CONTOH
http://IP-SERVER:8893/voucher?nas=NAS-CABANG
```

Portal mengunci paket dan order ke NAS tersebut. Jika parameter `nas` tidak ada, portal tidak menampilkan paket global dan meminta pelanggan memilih NAS sebagai fallback.

Voucher batch untuk operasional loket/reseller dapat dicetak langsung dari aplikasi. Format print dibuat ringkas agar satu kertas A4 dapat memuat banyak voucher, lengkap dengan nama usaha, paket, harga, tanggal, jam, QR code, dan link login Hotspot.

Untuk role reseller voucher, data dibuat terpisah berdasarkan pembuat voucher dan NAS yang dikunci pada user tersebut. Reseller hanya melihat, mencetak, dan mengelola voucher yang dibuat olehnya sendiri, sehingga stok voucher, transaksi, dan pendapatan reseller tidak tercampur dengan reseller lain. Admin dan role yang diberi kewenangan lebih tinggi tetap dapat melakukan audit sesuai kebutuhan operasional.

Expired mode mengikuti profile Hotspot, misalnya `None`, `Remove`, `Remove & Record`, `Notice`, dan `Notice & Record`. Mode `Remove & Record` akan menghapus user voucher setelah masa aktif habis tetapi tetap menyimpan record laporan, sedangkan mode notice mempertahankan data user dengan status yang sesuai.

## Terminal CLI Per OLT

Saat membuka **Daftar ONU**, ikon Terminal tersedia pada aksi OLT terpilih bagi
pengguna dengan hak pengelolaan OLT atau hapus ONU, termasuk teknisi. Hak terminal
tidak memberi izin reboot seluruh OLT atau pengelolaan akun OLT. Berlaku juga
untuk CDATA. Koneksi memakai
IP, protokol Telnet/SSH, port dan akun CLI yang sudah disimpan pada OLT tersebut,
bukan alamat atau password yang dikirim dari browser. Klik ikon CLI untuk membuka
jendela terminal khusus dan menghubungkan sesi. Browser harus mengizinkan pop-up.
Tidak ada perintah konfigurasi otomatis ketika sesi dibuka.

Terminal ini merupakan akses manual langsung ke perangkat, termasuk mode
konfigurasi dengan perintah lengkap yang dikenali. Batas keamanan aksi otomatis
vendor tetap berlaku di luar terminal.
Periksa OLT/PON/ONU sebelum mengirim perubahan. Gunakan HTTPS/VPN untuk akses
aplikasi; Telnet dari server ke OLT tetap tidak terenkripsi.

- Satu sesi per OLT dan per sesi login, maksimal dua terminal aktif pada server.
- Terminal berakhir setelah lima menit tanpa input, maksimal 30 menit per sesi.
  Menutup popup atau logout menutup koneksi. Perubahan target/akun OLT menuntut
  koneksi ulang; sesi milik pengguna lain tidak dapat dibaca atau dikendalikan.
- Monitoring memakai cache selama terminal aktif; aksi otomatis pada OLT yang
  sama ditahan agar tidak bertabrakan. Tidak menambah polling perangkat global.
- Output dibatasi di memori dan tidak disimpan ke database. Audit mencatat
  pembukaan akses, bukan isi perintah/password atau salinan konfigurasi perangkat.
- Sesi PTY meneruskan ketikan sebelum Enter serta mempertahankan kursor, warna,
  backspace dan tampilan asli perangkat. Tab, `?` dan riwayat panah mengikuti
  kemampuan firmware OLT, bukan daftar perintah dari browser. Prompt diperiksa
  sebelum Enter dijalankan; pemeriksaan hapus/reboot tetap berlaku. Ketikan yang
  masuk saat bantuan belum selesai diantrekan, bukan dibuang atau dieksekusi ulang.
- Pada layar sentuh, terminal memenuhi layar dan tinggi mengikuti keyboard.
  Bar utama satu baris berisi Ctrl, Tab, bantuan dan panah; tombol tambahan
  menyediakan Esc, Ctrl+C/Z, Space dan Enter. Tidak menggeser halaman horizontal.
  Tempelan banyak baris ditolak. Password `enable` disembunyikan; terminal tidak
  menyimpan riwayat perintah di browser/database. Riwayat pada OLT tetap mengikuti
  firmware dan kebijakan perangkatnya. Tidak menjalankan shell sistem server.
- xterm.js, addon ukuran, parser terminal dan node-pty menggunakan versi terpin.
  Aset browser disajikan lokal, bukan CDN. Installer/updater memeriksa dependency
  dan menyiapkan compiler build bila belum tersedia sebelum aktivasi. Parser/PTY
  hanya dimuat saat terminal digunakan, bukan saat membuka dashboard/member.
  Pembacaan output memakai long-poll terbatas pada sesi aktif, tanpa service atau
  port publik tambahan. Kegagalan jaringan tidak mengirim ulang perintah otomatis.
- Perintah hapus ONU yang dikenali **tidak dikirim mentah ke perangkat**. Target
  dicocokkan ke satu PON/ID/SN, terminal ditutup, lalu pratinjau Hapus ONU web
  dibuka. Konfirmasi, pemeriksaan offline/identitas, izin NAS dan hasil per tahap
  memakai alur yang sama. Integrasi aktif mengikuti OLT -> ACS; jika nonaktif,
  hanya OLT. Member/invoice/transaksi tidak ikut dihapus dari perintah hapus ONU.
- Pada ZTE, perintah lengkap `no shutdown` dapat dipakai setelah masuk ke
  interface PON dengan perintah lengkap dan respons berhasil. Mengaktifkan PON
  tidak menghapus ONU; perintah ini tidak membuka akses hapus atau reboot mentah.
- Alur tiga lapis tetap dimulai dari Hapus Pelanggan ketika pengaturannya aktif,
  bukan dari hapus modem. Perintah ambigu, singkatan hapus, script/separator dan
  reset tidak diteruskan. Aksi vendor yang belum terverifikasi tetap tidak dapat
  diterapkan melalui terminal, meskipun pratinjau dapat dibuka.

## Reboot OLT

### Kontrol PON

Pilih satu PON pada **Daftar ONU**, lalu buka **Aktifkan PON / Nonaktifkan PON**.
Kontrol hanya tersedia untuk Admin, Sekretaris dan Kepala Teknisi sesuai NAS.
Pembatasan berlaku pada tombol, API, serta perintah `no shutdown` di terminal;
peran lain yang memiliki akses monitoring tetap dapat membaca status PON.
Status dibaca dari konfigurasi administratif OLT, bukan disimpulkan dari jumlah
ONU: port **OFF** berwarna abu-abu gelap, sedangkan port aktif yang belum berisi
ONU diberi keterangan **Kosong**. Data yang belum terbaca tidak dianggap OFF.

Popup memeriksa ONU terdaftar, online dan belum terdaftar. Ketik alamat PON
lengkap dan setujui dampaknya sebelum menerapkan. Jika masih ada ONU online,
penonaktifan memerlukan konfirmasi tambahan dengan jumlah ONU yang sama seperti
pratinjau. Perubahan jumlah/status atau identitas sebelum aksi menahan perintah.
Server memeriksa ulang port fisik,
PON dan identitas ONU dalam sesi CLI yang sama sebelum perubahan serta membaca
hasilnya kembali. Perubahan tidak menghapus ONU/member/invoice, tidak melakukan
reboot kartu/OLT dan tidak otomatis menyimpan seluruh konfigurasi ke startup.

Nonaktif terencana menahan tiket LOS otomatis baru hanya pada PON tersebut.
Tiket sebelumnya dan laporan manual tetap ada. Setelah aktif kembali, jeda
pemulihan lima menit memberi waktu ONU tersambung. Hasil pengiriman yang belum
pasti tidak dikirim ulang otomatis; gunakan **Periksa Ulang** dahulu. Status
ringkasan memakai cache lima menit melalui polling existing, bukan query per ONU.
Aturan peran dan pengaman yang sama berlaku untuk driver OLT lainnya ketika
kontrol PON-nya sudah terverifikasi. Saat ini jalur kontrol terverifikasi tersedia
untuk ZTE dan CDATA GPON melalui jalur masing-masing; vendor lain tetap terkunci,
bukan memakai tebakan perintah ZTE. Pada CDATA, format autofind baru yang belum
terverifikasi menahan kontrol, bukan dianggap nol ONU. Pembacaan administratif
CDATA dibatasi empat PON per putaran dengan cache lima menit dan anggaran waktu
existing; tidak menambah scheduler atau pembacaan per ONU.
Jalur CLI CDATA, kontrol PON dan terminal memakai pengunci perangkat yang sama,
sehingga perubahan pada satu OLT tidak berjalan bersamaan.
Jika login CLI macet sebelum perintah pertama, koneksi PON dibatasi enam detik
dan boleh disambung ulang satu kali setelah izin serta target diperiksa ulang.
Seluruh operasi tetap memiliki anggaran waktu 18 detik. Setelah ada perintah
CLI terkirim atau hasil perubahan belum pasti, tidak ada pengiriman ulang
otomatis. Kode kegagalan dan tahap terakhir dicatat tanpa isi kredensial.

Pada **Daftar ONU**, tombol dengan ikon daya me-reboot seluruh OLT terpilih,
bukan satu ONU. Akses tersedia bagi Admin/Owner, Sekretaris, serta Kepala
Teknisi; Staf Teknisi tidak mendapat menu maupun izin API. Cakupan NAS kepala
teknisi tetap diperiksa server, termasuk bila memakai role NOC.

- Tampilan tombol seragam lintas vendor/model. Kesiapan dibaca saat popup dibuka,
  bukan ketika memuat daftar ONU. Bantuan CLI diperiksa tanpa mengirim Enter
  pada perintah reboot; firmware yang belum terverifikasi tidak dipaksa.
- Konfirmasi nama OLT dan persetujuan konfigurasi sudah disimpan wajib diisi.
  Tidak melakukan Save Config otomatis, factory reset atau reset kartu/PON.
- Sebelum perintah dikirim, penanda pemeliharaan tersimpan untuk OLT tersebut
  selama 15 menit. Tiket/WhatsApp LOS baru akibat reboot dijeda, observasi LOS
  dimulai ulang setelah jeda, dan tiket gangguan sebelumnya tidak dihapus.
  Perlindungan ini hanya satu record OLT, bukan seribu record per ONU.
- Satu pengiriman per konfirmasi, tanpa retry otomatis. Jika koneksi terputus
  setelah perintah terkirim, status tidak dipalsukan menjadi reboot terverifikasi;
  tunggu perangkat kembali online sebelum mencoba tindakan lain.
- Dev/tester boleh memeriksa kesiapan, tetapi tidak menjalankan reboot OLT asli.
  Tidak menambah scheduler, dependency atau polling global baru.

## Pratinjau Profil ZTE

Inventory ZTE C320 yang sudah diverifikasi dibaca melalui SNMP sistem dan CLI
baca-saja: kartu/port fisik, status serta identitas ONU per PON. Posisi memakai
frame/slot/port asli, termasuk PON kosong. Tabel yang tidak lengkap tidak
menimpa snapshot terakhir; nama dan redaman yang belum tersedia tetap `-`.
Satu tabel dibaca per PON, bukan satu koneksi per ONU. Status offline umum
tidak ditebak sebagai LOS atau dijadikan tiket gangguan otomatis.

Redaman sisi ONU dibaca melalui CLI per kelompok maksimal empat PON, lalu
serial dan posisi diperiksa ulang. Timeout metadata SNMP tidak menghapus
redaman yang berhasil diverifikasi. Nama dan jarak menggunakan cache terbatas
dengan retry SNMP maksimal tiga percobaan; pembacaan opsional tidak menghabiskan
anggaran waktu optik. Cache tidak menempel ke serial/posisi ONU yang berubah.
ONU yang kembali online diprioritaskan pada putaran pembacaan berikutnya, tanpa
menambah scheduler atau melebihi batas empat PON. Nilai native `N/A` tetap kosong.
CPU/RAM C320 memakai kartu pengendali aktif yang terverifikasi, bukan kartu PON,
dan mengikuti interval resource adaptif 15-60 detik. Model ONU dari type konfigurasi OLT
ditandai sumbernya; kolom pelanggan/ODP yang belum dipetakan tetap tidak ditebak.

Pada OLT ZTE yang sudah ditambahkan, ikon **Profil Layanan ZTE** membuka mode
Otomatis dan Manual. Tahap uji ini membaca profil melalui CLI, menggunakan cache
terbatas dan hanya melakukan pembacaan atas permintaan pengguna. Tidak menambah
polling background atau memakai SNMP SET.

- Otomatis merancang profil bandwidth berdasarkan angka Kbps, bukan nama profil.
  Profil yang cocok dapat digunakan kembali; nama bertabrakan tidak ditimpa.
- Manual memilih profil existing dan memeriksa apakah kapasitasnya mencukupi.
- Ikon profil pada baris ONU mengunci alamat dan SN terpilih. Baca Layanan ONU
  menampilkan kapasitas dan konfigurasi existing. Pratinjau edit bandwidth
  mempertahankan VLAN, service-port, T-CONT dan GEM; resource yang dipakai
  bersama layanan lain tidak diubah otomatis.
- Alamat ONU opsional memungkinkan pemeriksaan slot T-CONT/GEM yang terpakai.
  Batas efektif memakai nilai terendah kemampuan fisik dan ONU-type. VLAN yang
  sudah terikat dan slot yang penuh ditolak, bukan diambil alih.
- Beberapa VLAN satu layanan berbagi batas upload agregat pada satu T-CONT.
  Downstream dibaca sebagai batas per GEM/VLAN, bukan total agregat yang ditebak.
- Editor perancangan ini tetap **pratinjau**. Penerapan registrasi SN dan profil
  60/120 Mbps menggunakan alur konfirmasi terpisah di **Registrasi ONU** atau
  profil ONU. Dukungan baca C3xx tidak berarti seluruh C6xx sudah terverifikasi.

## Monitoring OLT CDATA

### Otomasi VLAN 100 Dan ACS

Pada OLT ZTE yang mendukungnya, **Pengaturan ACS** menyediakan satu ceklis
**Huawei/FiberHome: VLAN 100 + ACS otomatis untuk ONU baru**. Defaultnya tidak
dicentang pada instalasi baru. Kebijakan yang sudah disimpan mengikuti pengaturan
server tersebut; paket pembaruan tidak mengaktifkannya untuk server lain.

Saat diaktifkan, identitas dan dukungan modem diperiksa sebelum konfigurasi
dikirim. Kebijakan ini berlaku untuk registrasi baru setelah aktivasi, bukan
perubahan massal ONU existing. Pengiriman URL ACS tetap dapat diatur terpisah.

Daftar ONU mendukung ceklis lintas halaman dan hasil pencarian. Batch dibatasi
32 perangkat: reboot hanya untuk ONU online dan hapus untuk ONU offline yang
mendukung aksi tersebut. Konfirmasi menampilkan perangkat yang dituju, lalu
perintah diproses satu per satu. Jika hasil belum pasti, periksa perangkat
sebelum mengulang; riwayat pelanggan dan transaksi tidak ikut dihapus.

Pembacaan GenieACS/OLT memakai cache terbatas. Aksi tulis tetap memeriksa izin,
NAS dan identitas perangkat. Pembaruan sumber aplikasi tidak menyalin data
pelanggan, status penahanan migrasi, kredensial atau konfigurasi web ACS dari
server lain. Definisi ACS kustom tetap dilindungi oleh pemeriksaan aset kelolaan.

### Respons Dan Cache

Daftar ONU seluruh vendor menggunakan snapshot bersama di memori/Redis, dengan
pagination delapan ONU dan pencarian di seluruh PON pada OLT terpilih. Pergantian
halaman tidak memicu pembacaan seluruh perangkat; waktu sampel tetap ditampilkan.
Permintaan cache bersamaan digabung dan dibatasi, termasuk setelah restart.

Pengaturan ONU ZTE menggunakan maksimal dua sesi untuk daftar perintah baca yang
diizinkan. Cache tampilan berlaku 15 detik; kegagalan atau respons lebih dari enam
detik mengembalikan pembacaan baru dan antrean ke satu sesi selama satu menit.
Vendor lain tetap memakai transport terverifikasi masing-masing, bukan dipaksa
memakai perintah ZTE. Jalur VPN tidak dianggap lokal hanya karena memakai IP privat.
Simpan, hapus, reboot dan terminal tetap eksklusif, memeriksa SN/posisi/izin terbaru
dan tidak mengulang aksi ambigu. Data lama saat gangguan hanya boleh ditampilkan
sebagai baca-saja; bukan bukti konfigurasi terkini. Pembacaan pertama tetap
bergantung pada respons perangkat dan jaringan.

- Menu **Monitoring > OLT** menyediakan tambah/edit OLT secara manual: nama,
  IP manajemen, port, community SNMP baca, NAS, dan koordinat opsional.
- Tahap awal mendukung CDATA GPON dengan MIB enterprise `17409`. Monitoring dasar
  memakai SNMP v2c GETBULK tanpa SET. Paket `snmp` menyediakan `snmpbulkwalk`.
- Status ONU dibedakan menjadi Online, LOS, Dying Gasp, dan Other. Akun CLI opsional
  di form OLT membaca satu daftar `show ont status-count` per siklus, bukan per ONU.
  LOS/Dying Gasp hanya ditampilkan jika dilaporkan OLT. Penyebab yang tidak tersedia
  masuk Other dengan penanda belum terbaca, bukan ditebak dari redaman.
- Dashboard menampilkan ringkasan status, filter NAS, kesehatan tiap OLT, dan port
  PON yang dapat diklik. Daftar ONU memakai pencarian dan pagination server-side;
  tidak ada polling SNMP/CLI baru setiap kali membuka halaman atau mengganti filter.
- Status PON/ONU, serial, model, redaman RX, dan jarak dibaca di latar belakang.
  Cache diperbarui bergilir sekitar tiga menit; halaman tidak memicu walk baru.
  Kegagalan pembacaan ditandai dan data terakhir dipertahankan, bukan dianggap nol.
  Field yang memang tidak tersedia ditampilkan `-`.
- Admin, sekretaris, owner, dan NOC mengelola koneksi OLT. Staf teknisi tidak
  menambah, mengubah, atau menghapus integrasi OLT. Teknisi tetap dapat melihat
  monitoring, menautkan ONU ke pelanggan/ODP, mengelola satu ONU dan menangani tiket.
  Konfigurasi PON, provisioning, dan reboot seluruh OLT mengikuti izin terpisah;
  akses terminal tidak dapat dipakai untuk melewati pembatasan tombol web.
  Admin/owner/NOC, teknisi, dan sekretaris dapat reboot atau hapus satu ONU lewat CLI jika
  akun CLI diaktifkan admin. Batas NAS teknisi tetap berlaku. Community/password
  CLI tersimpan terenkripsi dan tidak dimuat pada daftar monitoring. Community
  hanya dapat dibaca melalui pengaturan oleh pemegang izin pengelolaan. Menu OLT tersedia
  untuk semua role selain finance dan reseller (termasuk Mitra/Reseller). Collector
  dan viewer hanya melihat monitoring. Sekretaris memiliki izin setara Admin;
  seluruh aksi perangkat tetap memerlukan konfirmasi dan verifikasi yang sama.
  Menu tiket tersedia untuk semua role selain collector dan reseller. Finance dan
  viewer hanya membaca tiket; penanganan tetap mengikuti izin petugas yang ada.
- Hapus ONU membutuhkan konfirmasi serial dan persetujuan dampak layanan. Server
  memeriksa serial terbaru melalui SNMP dan sekali lagi lewat CLI sebelum aksi.
  Tidak ada hapus massal, perintah bebas, auto-delete, atau reboot saat polling.
  Jika SN sama muncul di beberapa PON, aksi dikunci pada posisi OLT/PON/ID ONU
  dari baris yang dipilih, bukan seluruh ONU dengan SN tersebut. Permintaan lama
  tanpa posisi ditolak bila ambigu. Peringatan ranging pada ONU offline tidak
  dianggap kegagalan identitas jika SN masih terbaca dan terverifikasi. ONU yang
  terbukti sudah tidak terdaftar ditandai demikian tanpa mengirim hapus ulang.
  Member, invoice, pembayaran, dan riwayat tiket tidak ikut dihapus. Tidak ada
  perintah save/write konfigurasi global otomatis. Aksi masuk audit internal.
  Installer/update menyertakan klien `telnet`, bukan service tambahan. Batasi akses
  manajemen OLT ke LAN/VPN karena Telnet tidak mengenkripsi jalur koneksi.
- Koordinat yang diisi muncul pada peta pelanggan dan jaringan fiber. Penautan ONU
  ke pelanggan/ODP dilakukan eksplisit, tidak menebak identitas dari nama ONU.
- Checkbox **Tiket Otomatis & WA Petugas** di **Pengaturan Tiket** berlaku untuk semua
  OLT dan default tidak dicentang, termasuk setelah pembaruan jika belum pernah
  diatur. Saat nonaktif, monitoring dan tiket manual tetap berjalan; tiket yang
  sudah ada tidak dihapus dan pemulihannya tetap diperiksa. Satu checkbox mengatur
  pembuatan tiket LOS otomatis dan WhatsApp petugas. Pilih penerima saat mengaktifkan.
  Konfigurasi lama yang hanya menyalakan WhatsApp tidak otomatis menyalakan tiket
  saat update. Pesan gangguan massal ke pelanggan tetap memakai pilihan terpisah.
- Jika tiket otomatis diaktifkan, ONU yang dilaporkan LOS dibuatkan tiket di **Monitoring > Tiket Layanan**,
  terhubung ke OLT/PON/serial dan pelanggan/ODP bila sudah ditautkan. Dying Gasp,
  Other, data lama, dan pembacaan gagal tidak membuat tiket LOS. Satu gangguan
  yang belum pulih tidak membuat tiket berulang, termasuk setelah restart.
  Tiket aktif yang sudah ada digunakan kembali, bukan digandakan.
- Penerima WhatsApp dipilih melalui ceklis di **Pengaturan Tiket**. Daftar
  dikelompokkan menjadi Petugas Gangguan dan Tagihan/Pembayaran, dilengkapi
  pencarian nama/nomor/NAS dan filter Hanya Terpilih. Keuangan/tukang tagih hanya
  menerima kategori Tagihan/Pembayaran sesuai cakupan NAS. Nomor mengikuti data
  user; akses tiket dan nomor WhatsApp harus valid sebelum dapat dipilih.
  Ceklis penerima tidak memberikan izin mengambil/menangani tiket teknis atau
  mengelola OLT. Akses menu tiket tetap mengikuti pengaturan user; tukang tagih
  terpilih dapat membaca tiket pembayaran pada NAS-nya tanpa melihat gangguan
  pelanggan lain. Admin, Owner dan Sekretaris memiliki ceklis Gangguan serta
  Tagihan/Pembayaran yang terpisah; boleh memilih salah satu atau keduanya.
  Pilihan tagihan untuk administrator default tidak dicentang dan tidak
  membatasi hak superuser. Pilihan Keuangan/tukang tagih yang sudah diaktifkan
  sebelumnya tetap dipertahankan. Maksimal 25 penerima per kategori dipertahankan
  untuk membatasi antrean.
- Satu pelanggan hanya memiliki satu penanganan **gangguan** aktif. Laporan
  gangguan berbeda kategori di WifiKu ditambahkan ke tiket layanan yang masih
  aktif; pengajuan berulang oleh petugas menunjukkan nomor tiket yang harus
  dilanjutkan. Jika gangguan sudah ditangani pada tiket OLT, pengajuan pelanggan
  diarahkan untuk menghubungi admin tanpa membuka tiket kedua atau mengekspos
  catatan teknis internal. PSB, tambahan layanan, perubahan paket, pembayaran,
  serta permintaan non-gangguan tetap dapat dibuat terpisah.
- Ringkasan permintaan non-gangguan berisi data pemohon, kontak, alamat dan
  rincian permintaan, tanpa informasi modem atau pembacaan ACS. Gangguan per
  pelanggan tetap menampilkan akun internet dan redaman terakhir jika tersedia.
  Gangguan ODP/ODC/PON menampilkan daftar pelanggan terdampak yang sudah
  terpetakan, bukan satu identitas modem; daftar memakai pencarian dan pagination
  dari snapshot existing. Data lama ditandai belum terverifikasi, tidak ditebak
  menjadi online. Aturan pemulihan dan konfirmasi selesai tetap berlaku.
- Saat modem diganti, LOS mengikuti penanganan gangguan pelanggan yang masih
  aktif jika ID pelanggan atau snapshot modem/posisi sebelumnya terverifikasi.
  Snapshot dibatasi delapan perangkat per tiket dan mengikuti pembacaan/cache
  existing, bukan polling tambahan. Modem yang tidak diketahui pemiliknya tidak
  dicocokkan dari nama/description; gangguannya tetap diproses normal. Perubahan
  pemilik, NAS atau posisi tidak mewarisi snapshot lama. Tiket layanan tetap
  diselesaikan oleh petugas, bukan otomatis akibat modem kembali online.
- LOS baru harus terbaca **tiga kali berturut-turut pada pembacaan baru**, dengan
  jarak hitungan minimal tiga menit, sebelum membuat tiket atau mengantrekan WA.
  Normalnya konfirmasi membutuhkan sekitar enam menit sejak pertama terdeteksi,
  ditambah waktu menunggu polling pertama. Refresh cepat dan cache yang sama
  tidak menambah hitungan. Online, Dying Gasp, status tidak diketahui atau ONU
  hilang pada inventory yang valid membatalkan pengamatan; timeout tidak dihitung.
  Pengamatan terbatas tersimpan saat restart, terikat OLT/revisi/posisi/serial,
  dan jeda pembacaan terlalu panjang memulai konfirmasi ulang. Penanda reboot
  aplikasi lima menit tetap berlaku, lalu LOS harus dikonfirmasi kembali.
  Tiket yang sudah ada dan pemulihannya tetap berjalan; tidak mengubah status
  asli OLT, menambah polling, atau menebak gangguan listrik massal.
- Pemeriksaan reboot berlaku lintas vendor dan tidak bergantung pada izin aksi
  tulis OLT. Inventory ONU yang valid dengan status Down/Offline tanpa alasan
  tetap diamati, tetapi tidak dianggap LOS dan tidak membuat tiket otomatis.
  Bukti offline umum tidak dapat dipakai untuk melengkapi tiga pembacaan LOS.
  Dying Gasp/PowerDown/PWRDOWN tidak dihitung sebagai LOS. Driver tanpa inventory
  ONU yang terverifikasi tetap menyatakan data belum tersedia, bukan dianggap
  lolos pemeriksaan. Putaran banyak OLT mendapat toleransi jeda pengamatan
  terbatas tanpa menambah polling atau mengurangi minimum tiga pembacaan baru.
- Saat ONU terkonfirmasi online kembali, tiket LOS satuan **ditutup otomatis**,
  dengan catatan pemulihan dan riwayat petugas tetap tersimpan. Untuk PON/ODP,
  target pemulihan kelompok mengikuti aturan per ODP di bawah; data kosong dan
  timeout bukan bukti pemulihan. Tiket manual tetap ditutup oleh petugas.
  Jika tiket sudah selesai dan kemudian terjadi
  LOS baru setelah pemulihan, sistem dapat membuat tiket kejadian berikutnya.
  Pemeriksaan mengikuti cache/polling OLT yang sudah ada, tanpa polling tambahan.
- Pesan tiket LOS menyertakan **Redaman terakhir** beserta sumber dan waktu data.
  Pembacaan terakhir OLT yang valid diprioritaskan; jika tidak tersedia, gunakan
  nilai ACS dari identitas modem/akun/NAS yang cocok. Data ACS ikut dalam batch
  identitas background existing, bukan summon atau permintaan per pesan. Nilai
  tanpa timestamp, positif/nol, ambigu atau milik modem pengganti tidak ditebak.
  Jika keduanya tidak tersedia, tampil `-`. Tiket kelompok memakai rentang nilai
  dan cakupan ONU yang datanya valid, bukan menganggap satu angka mewakili ODP.
  Snapshot nilai disimpan pada tiket agar tetap terbaca setelah restart; waktu
  data tidak diganti menjadi waktu kirim. Placeholder template: `[last_rx]`.
- Tiket gangguan ODP menghitung anggota yang benar-benar terpetakan, bukan
  kapasitas tetap 8/16 port. Target pemulihan minimal **90% ONU layak hitung online**
  pada setiap ODP; modem yang terbukti kehilangan daya dipisahkan dari hitungan.
  Semua modem mati, status tidak dikenal, data ganda, perangkat hilang dari snapshot
  atau pembacaan lama bukan bukti pulih. Redaman tidak menjadi syarat penutupan.
  Target tercapai hanya menandai **siap dikonfirmasi selesai**. Tiket ODP/ODC tetap
  aktif sampai penanggung jawab/tim teknisi yang ditugaskan mengonfirmasi Selesai; tidak
  ditutup otomatis. Pengelola berwenang tetap dapat membantu penugasan/konfirmasi.
  Teknisi hanya dapat menutup tiket ODP/ODC/PON yang ditugaskan setelah target
  terbaru tervalidasi oleh server. Penutupan manual tiket lainnya dan pembukaan
  kembali tiket selesai hanya diizinkan untuk Admin/Sekretaris. Pembatasan berlaku
  di UI serta API, bukan sekadar menyembunyikan pilihan status.
  Gangguan PON/area ODC memeriksa target masing-masing ODP, bukan hanya rata-rata
  global; pelanggan belum terpetakan diperiksa dalam kelompok terpisah.
  Pemetaan ODP/ODC tidak dibuat dari perkiraan nama atau kapasitas. Pelanggan tanpa
  ODP dan ODP tanpa ODC tetap mempertahankan pemetaan mandirinya.
  Setelah konfirmasi selesai, sisa LOS tetap tercatat dan diproses sebagai gangguan
  ONU pada pembacaan berikutnya, dengan tim penanganan sebelumnya bila masih berwenang,
  bukan diberi status normal hanya karena target kelompok telah tercapai.
- Gangguan dikelompokkan menurut **port PON sebenarnya**, bukan kapasitas splitter
  8/16 ONU. Indikasi gangguan **PON / Area ODC** muncul jika sedikitnya 3 ONU dan
  50% ONU pada PON yang sama terpantau LOS, atau port PON dilaporkan down dengan
  ONU LOS. Ini indikasi gangguan bersama, bukan kepastian kerusakan fisik ODC.
  ODP hanya dikelompokkan jika sudah dipetakan, dengan sedikitnya 2 ONU dan 50%
  ONU pada ODP terpantau LOS. Tanpa pemetaan, gangguan tetap dicatat per ONU.
- Teknisi dapat **Ambil** tiket yang belum ditugaskan, menambahkan **Progres**, lalu
  menandai selesai. Pengambilan serentak dilindungi agar satu tiket tidak diambil
  dua petugas; teknisi tidak dapat mengubah pekerjaan petugas lain. Riwayat progres
  dibatasi 50 catatan per tiket. Koordinator dapat mengatur penugasan.
- Template gangguan ONU/ODP/ODC, PSB, permintaan layanan dan penyelesaian tersedia
  melalui **WhatsApp Gateway > Template Tiket**. Pengaturan di menu tiket hanya
  berisi checkbox notifikasi serta penerima petugas, termasuk teknisi dan sekretaris.
  Default nonaktif. Mengaktifkannya tidak mengirim ulang semua tiket lama;
  pratinjau menyediakan tombol kirim untuk mencoba tiket yang dipilih.
  Pengiriman memakai gateway WhatsApp billing yang sudah tertaut dan antrean
  yang sama, tanpa service/dependency tambahan. Mematikannya membatalkan pesan
  tiket yang belum terkirim, bukan pesan invoice/pembayaran. Pesan yang sudah
  dikirim tidak dapat ditarik kembali oleh checkbox ini.
- WA gangguan baru dikirim hanya ke penerima terpilih. Pengambilan tiket dan
  catatan progres tidak mengirim WA. Pesan selesai/pulih hanya ke penanggung jawab
  dan pendamping tiket, dengan validasi role, nomor WA dan akses NAS;
  jika belum ada petugas, selesai cukup tercatat di web. Notifikasi ONU/gangguan
  yang sama dibatasi sekali per penerima selama 30 menit, termasuk ketika LOS
  berulang membuat tiket kejadian baru. Tidak ada perubahan pada mekanisme
  pengelompokan atau siklus penutupan tiket.
- Antrean tiket disaring sebelum kirim: pesan pengambilan/progres lama,
  penyelesaian bukan untuk petugas, gangguan yang sudah ditangani/pulih, dan
  pesan berulang dibatalkan dengan status **Dibatalkan** pada riwayat WA Gateway.
  Isi/riwayat tidak dihapus oleh pembersihan ini; pengiriman ulang pesan tiket
  yang dibatalkan atau sudah terkirim diblokir. Batas histori WA yang sudah ada
  tetap berlaku. Pesan invoice, pembayaran, OTP dan broadcast tidak dibatalkan.
- Checkbox **Kirim WhatsApp gangguan massal ke pelanggan** pada Pengaturan Tiket
  default **nonaktif** dan terpisah dari notifikasi petugas. Jika diaktifkan, hanya
  kejadian baru dan pelanggan terpetakan yang benar-benar terdampak yang diproses;
  tidak mengirim ulang riwayat gangguan. Identitas/NAS/nomor kontak diperiksa lagi
  sebelum pengiriman. Maksimum 1.024 penerima unik per kejadian, dengan deduplikasi
  nomor dan catatan pengiriman per tiket yang tetap ada saat histori WA dipangkas.
  Antrean memakai gateway existing, jeda minimal 45 detik atau konfigurasi yang
  lebih besar, tambahan jitter dan istirahat 120 detik per 20 pesan. OTP, bukti
  pembayaran dan notifikasi teknisi tetap lebih diprioritaskan. Jeda mengurangi
  risiko, bukan jaminan kebal pembatasan WhatsApp.
  Pemberitahuan perbaikan baru diantrikan setelah penanggung jawab/tim mengonfirmasi
  Selesai, hanya kepada pelanggan yang telah menerima pesan gangguan.
  Pelanggan yang masih LOS mendapat pesan pemeriksaan lanjutan, sedangkan modem
  kehilangan daya diminta dinyalakan; tidak dinyatakan normal secara massal.
  Menonaktifkan checkbox membatalkan antrean pelanggan yang belum terkirim.
- Notifikasi gangguan memiliki prioritas di atas reminder/invoice massal dan
  broadcast, tetapi OTP dan bukti pembayaran tetap lebih tinggi. Tiket tidak
  mengikuti tanggal antrean broadcast yang sudah panjang. Pengiriman tetap satu
  worker, dengan jeda minimal 15 detik atau nilai jeda WA yang lebih besar, serta
  tambahan 90 detik per batch 20 pesan tiket saat antrean menumpuk. Dispatcher dipicu setelah tiket tersimpan;
  konfigurasi jam kirim gateway tetap dihormati. Upgrade hanya menyesuaikan job
  tiket lama yang belum terkirim, bukan jadwal/isi pesan invoice atau pembayaran.
- Pesan menyertakan link `/tkt.html?id=...` dan nomor tiket berawalan `TKT`.
  Tautan lama tetap dapat dibuka; ID tiket dan riwayat tidak diganti. Halaman ini hanya memuat
  detail setelah autentikasi dan pemeriksaan role/akses NAS. Jika belum login,
  verifikasi login billing tetap berlaku, lalu kembali langsung ke tiket,
  bukan dashboard. Teknisi/sekretaris dapat mengambil tiket dan mengisi progres
  dari halaman ringkas tersebut. Membuka link atau pratinjau WA tidak otomatis
  mengambil tiket; tombol **Ambil Tiket** tetap harus ditekan dengan sesi/CSRF valid.
  Link memakai URL publik billing di pengaturan Payment Gateway, bukan token
  login, password, maupun alamat yang diambil dari header permintaan.
- Menu **Tiket Layanan** terpisah dari monitoring OLT, dengan dua tab **Aktif** dan
  **Selesai**. Status Baru/Diambil/Dikerjakan tersedia pada filter status, ditambah
  filter jenis Gangguan/Permintaan, NAS/OLT/lingkup dan pencarian langsung.
  Pagination 10/25/50/100 diproses server-side; daftar tidak memuat seluruh riwayat
  progres atau memicu polling SNMP. Riwayat lengkap dimuat saat dibuka. Akses daftar
  tiket hanya melalui submenu tersebut, tanpa tombol/tautan tiket di halaman OLT.
  Tidak ada salinan dataset, service, database, atau instalasi tambahan.
- Tiket memiliki petugas, catatan, status, lihat ONU, dan salin pesan. Tiket otomatis
  awalnya belum ditugaskan. WhatsApp pelanggan hanya melalui opt-in gangguan massal.
  Riwayat tiket selesai dibatasi 180 hari
  dan maksimum 1.000; tiket aktif tidak dibuang otomatis.
- Setelah mengambil tiket, penanggung jawab dapat memilih beberapa teknisi
  pendamping melalui ikon tim. Pendamping berwenang dapat membalas dan mengisi
  progres, tetapi tidak mengambil alih penanggung jawab atau mengubah anggota tim.
  Perubahan tim dan progres dicatat pada riwayat petugas; batas role/NAS tetap berlaku.
- Detail tiket menampilkan redaman terakhir OLT dalam dBm beserta waktu pembacaannya.
  Data memakai snapshot yang sudah tersedia tanpa polling tambahan. Jika belum
  pernah terbaca, nilainya ditandai belum tersedia, bukan nol atau perkiraan.
- Pemilihan pelanggan pada form tiket mengisi nama, kontak, alamat dan koordinat
  yang tersimpan. Jika koordinat belum ada, petugas boleh mengisi lokasi khusus
  tiket tanpa menimpa data member. Tiket PSB menyediakan pilihan paket PPP-DHCP
  aktif; nama dan harga paket disimpan pada tiket dan dicantumkan di pesan PSB.
  Membuat tiket tidak membuat akun internet, invoice atau perubahan paket otomatis.
  Pesan PSB, permintaan layanan dan gangguan memakai keterangan sesuai kategorinya.
- Maksimum awal 32 OLT. Snapshot tidak membuat riwayat per polling di database.
  Menghapus integrasi hanya menghapus metadata billing; OLT dengan riwayat tiket
  cukup dinonaktifkan agar riwayat tetap terjaga. Lingkungan demo/dev tetap memakai
  data simulasi tanpa koneksi OLT produksi.

### Bantuan Pelanggan WifiKu

- Ikon bantuan di bagian atas membuka tiket layanan tanpa menambah navigasi bawah.
  Pelanggan dapat melaporkan gangguan internet/WiFi atau mengajukan perubahan paket,
  tambahan layanan, pindah alamat, koreksi data, dan pertanyaan pembayaran.
- Permintaan tidak otomatis mengubah paket, harga, invoice, maupun status layanan.
  Petugas memeriksa dan memprosesnya melalui kewenangan billing yang sudah ada.
- Pelanggan hanya dapat membaca tiket dan percakapannya sendiri. Balasan pelanggan
  terpisah dari catatan penanganan internal; petugas mengambil tiket sebelum membalas.
  Notifikasi WA tiket mengikuti penerima, prioritas, dan jeda aman yang sama, tanpa
  mengirim ulang WA untuk setiap balasan percakapan.
- Foto opsional dikompresi WebP maksimal 256 KB, disimpan di folder privat, bukan
  base64 database atau upload publik. Akses foto memerlukan sesi dan hak atas tiket.
  Maksimum 5 foto/100 pesan per tiket dan 5 tiket aktif per pelanggan; pengiriman
  dibatasi dan kategori aktif yang sama menggunakan percakapan yang sudah tersedia.
  Riwayat selesai mengikuti retensi tiket, dan foto yatim dibersihkan setelah 7 hari.
- Status modem menggunakan cache OLT yang telah tersedia, tanpa polling tambahan.
  LOS ditampilkan sebagai **Sinyal fiber terputus**, dying gasp sebagai **Modem
  kehilangan daya**. Identitas yang tidak cocok, ambigu, atau data lama tidak dianggap
  LOS. Tiket pelanggan tidak otomatis ditutup hanya karena modem terpantau online.

### Pemetaan PPPoE, OLT dan ACS

| Data | Sumber utama |
| --- | --- |
| Pelanggan, paket, pembayaran, invoice dan isolir | Billing |
| Sesi PPPoE/DHCP dan penggunaan | RADIUS |
| WiFi, WAN, suhu dan perangkat terkoneksi | ACS |
| PON/ONU, LOS, kehilangan daya dan kondisi optik | OLT |

OLT dan ACS opsional dan tidak saling mensyaratkan. Jika salah satunya tidak
tersedia, informasi yang masih dapat dibaca tetap digunakan. Jika keduanya belum
terhubung, billing/RADIUS tetap berjalan; status modem tidak dipalsukan menjadi
offline atau nol. Data OLT lama tidak menutupi ACS yang masih tersedia.

Pemetaan baca memakai ID pelanggan/akun, NAS dan SN yang dinormalisasi, bukan
kemiripan nama atau IP dinamis. Hasil ambigu tidak dipakai sebagai target konfigurasi
WifiKu. Observasi ACS yang cocok dapat membantu mengenali pelanggan di OLT melalui
cache terbatas, tanpa menulis ulang identitas pelanggan atau SN permanen. Menu
WiFi/reboot tidak perlu membaca ulang riwayat invoice dan usage hanya untuk
menentukan modem. Lookup bersamaan digabung, cache hasil konfigurasi tetap
diinvalidasi, dan pembacaan identitas tidak melakukan summon massal.

Pencocokan otomatis memakai **SN OLT -> SN ACS -> akun internet -> member/NAS**.
Izin diatur melalui **Pengaturan Sistem > Integrasi Pelanggan, ACS & OLT >
Aktifkan integrasi dan sinkron otomatis**. Sakelar langsung tersimpan, default
instalasi baru **nonaktif**. Menonaktifkannya menghentikan pencocokan otomatis
dan penggunaan cache otomatis, bukan monitoring biasa, tiket manual atau billing.
Tiket LOS tetap dapat dibuat dari OLT yang terhubung; data pelanggan/ODP mengikuti
pemetaan manual bila sinkron otomatis nonaktif. Laporan WifiKu tetap tersedia.
Form tambah/edit OLT menyediakan **Tes SNMP** dan **Tes Telnet** tanpa harus
menyimpan perubahan. Tes SNMP memeriksa identitas sistem melalui v2c; Telnet
memeriksa login dan pembacaan versi, bukan konfigurasi ONU. Jika ping berhasil
tetapi SNMP timeout, periksa layanan SNMP di OLT, port, community dan ACL IP
server billing. Kredensial tersimpan tetap terenkripsi dan tidak ditampilkan
di hasil tes. Tombol **Baca OLT** menyegarkan satu OLT; **Baca ulang semua OLT**
memasukkan OLT berizin ke antrean worker secara bergiliran dengan pembatasan
klik, tanpa summon ACS atau scan SNMP serentak.

**Simpan Konfigurasi OLT** merupakan aksi pengelola untuk menyimpan seluruh
konfigurasi berjalan ke penyimpanan permanen perangkat, tanpa reboot. Periksa
semua perubahan OLT terlebih dahulu, lalu konfirmasikan nama perangkat. Aksi
ini tidak berjalan otomatis saat refresh atau tes koneksi. Save dibatasi satu
menit per OLT, sesi CLI dikunci, dan respons sukses perangkat wajib terbaca.
Jika hasil belum pasti, periksa OLT sebelum mengulang. Konfigurasi koneksi
billing yang diedit pada form disimpan terpisah dan bukan Save Config OLT.

### Alur Integrasi Tiga Lapis

| Lapis | Alur | Pengaman dan data yang dipertahankan |
| --- | --- | --- |
| 1. Identitas | Pelanggan/akun internet, ACS, lalu ONU OLT dicocokkan berdasarkan identitas perangkat yang tepat dan NAS yang sesuai. | Tidak menebak pemilik dari description. SN ganda, modem pindah, akun berbeda, atau sumber kedaluwarsa tidak dipaksakan cocok. |
| 2. Penggantian modem | Hapus ONU pada OLT, kemudian hapus record ACS yang terbukti milik modem itu. | Wajib konfirmasi, posisi PON/ONU dan SN/MAC diverifikasi ulang, modem masih online ditahan. Member, akun internet, invoice dan pembayaran tetap tersimpan. |
| 3. Pelanggan berhenti | Pada hapus satu user PPP-DHCP, pilih ikut hapus perangkat terkait dan periksa pratinjau OLT/ACS. | Wajib integrasi aktif, izin teknis lengkap, sakelar khusus, ketik username dan persetujuan. Perangkat diproses dahulu; user/member baru dihapus setelah tahap perangkat selesai. |

Sakelar **Izinkan hapus pelanggan beserta perangkat OLT/ACS terkait** ada di
Pengaturan Sistem dan default **nonaktif**, terpisah dari integrasi identitas.
Pilihan ikut hapus perangkat juga tidak dicentang otomatis; hapus massal tidak
menjalankan penghapusan perangkat. Tanpa pilihan itu, aturan hapus billing tetap
seperti sebelumnya. Tidak ada penghapusan otomatis hanya karena akun isolir,
terminated, modem offline, atau integrasi diaktifkan.

Record yang terbukti tidak ada dapat dilewati; sumber yang dikonfigurasi tetapi
timeout bukan dianggap kosong. ACS yang belum dikonfigurasi dilewati dengan
status yang jelas. Jika hanya sebagian tahap selesai, user/member dipertahankan;
gunakan pratinjau ulang untuk melanjutkan posisi yang sama, bukan mengulang
perintah secara buta. Jurnal pemulihan dibatasi 100 proses terakhir. Hasil per
tahap tercatat di audit dan catatan Cabut. Riwayat pembayaran/invoice lunas tetap
disimpan; tagihan belum lunas mengikuti aturan pembatalan saat pelanggan dihapus.

GPON memakai serial; EPON memakai MAC antarmuka ONT asli yang cocok tepat dengan
ACS, bukan MAC perangkat WiFi pelanggan. Penghapusan gabungan menahan hasil
ganda, NAS/pemilik berubah dan inform modem yang masih baru. Penelusuran hanya
berjalan saat pratinjau/konfirmasi, tidak menambah polling normal setiap baris.

Alamat utama tetap berasal dari member. Jika kosong, satu tag alamat ACS yang
jelas dapat dipakai dari modem terverifikasi, termasuk untuk pelanggan di luar
billing. Tag boleh berisi alamat langsung, misalnya `Jl. Contoh No. 10`; awalan
`Alamat:` tidak wajib dan tidak digandakan dalam pesan. Tag NAS, status, akun,
model dan beberapa alamat yang ambigu tidak dijadikan alamat atau bukti pemilik.

### Izin Tiket Per User

Tiket dapat ditangani oleh satu penanggung jawab dan beberapa teknisi pendamping.
Setelah tiket diambil, penanggung jawab atau koordinator membuka **Tim Penanganan**
untuk memilih pendamping aktif dalam cakupan tiket. Pendamping dapat memperbarui
progres dan membalas pelanggan, tetapi tidak mengambil alih penanggung jawab atau
mengubah tim. Perubahan tim dan progres dicatat pada audit; perubahan tim tidak
menjadi pesan progres pelanggan. Notifikasi selesai ditujukan ke anggota tim yang
masih berwenang, melalui antrean dan jeda WhatsApp existing, tanpa broadcast baru
untuk setiap perubahan anggota/progres. Tiket lama tetap dapat dipakai satu petugas.

Detail tiket dan tautan tiket menampilkan **Redaman terakhir OLT** beserta waktu
pembacaan jika tersedia. Nilai negatif yang valid disimpan pada snapshot OLT yang
sudah ada dan tidak dihapus hanya karena ONU offline. Identitas SN/MAC dan posisi
harus cocok; modem pengganti atau posisi ambigu tidak mewarisi nilai modem lain.
Jika belum pernah terbaca, ditampilkan belum tersedia, bukan angka nol palsu.
Tidak menambah polling SNMP/ACS, tabel riwayat baru, atau query OLT per baris tiket.

Role Keuangan dapat membuat tiket layanan tanpa hak menangani tiket atau
mengelola OLT. Di tambah/edit User tersedia ceklis **Akses Tiket Layanan** untuk
user nonteknis: aktif menampilkan menu dan mengizinkan pembuatan tiket; nonaktif
menyembunyikan menu sekaligus menolak API tiket. Role teknis/admin tetap memakai
izin tugasnya. Grant tambahan tidak membuka reboot, hapus ONU, pengaturan OLT,
atau pengubahan progres. User yang sebelumnya tidak punya hak baca tiket hanya
melihat tiket layanan buatannya sendiri, tetap sesuai batas NAS/suffix mitra.
Pemeriksaan memakai data user/sesi existing, tanpa scheduler atau query tambahan.

### Dukungan Vendor

Vendor dipilih saat menambah OLT. Jenis vendor integrasi yang sudah tersimpan
tidak dapat diganti agar format indeks dan identitas ONU lama tidak tercampur.

| Vendor | Monitoring Pada Rilis Ini | Aksi Perangkat |
| --- | --- | --- |
| CDATA GPON | Jalur SNMP/CLI yang telah terverifikasi | Hapus, reboot, description dan Save Config dengan pengamanan |
| Tarmoc, BTPON | Adapter inventory live baca-saja; kompatibilitas tetap bergantung model/firmware | Terkunci sampai aksi model terverifikasi |
| HSGQ GPON/EPON | GPON membaca PON fisik dan inventory terverifikasi per PON, termasuk ONU ID 0; EPON mempertahankan adapter baca-saja | HSGQ-G008ID dengan firmware terverifikasi: ganti nama, reboot, hapus offline, dan Save Config; model/firmware lain tetap terkunci |
| HIOSO EPON | Inventory web/CLI dan deteksi 2/4 PON | Ganti nama, reboot, dan hapus ONU melalui form web yang cocok; MAC/PON diperiksa ulang dan hapus wajib offline |
| ZTE, Huawei, VSOL, BDCOM/Baudcom, FiberHome | SNMP dasar: identitas sistem dan antarmuka; inventory ONU belum dinyatakan terverifikasi | Terkunci sampai aksi model terverifikasi |

HSGQ GPON memprioritaskan SNMP untuk port fisik dan CLI untuk status serta aksi.
Redaman ONU dilengkapi melalui endpoint baca bawaan perangkat, paling banyak
delapan ONU pada halaman aktif, dengan pemeriksaan SN/PON dan cache terbatas.
Pembacaan ini berjalan di background; query optical massal tidak dipakai.
Data yang tidak tersedia tetap kosong, bukan diisi dengan angka perkiraan.
CPU dan RAM HSGQ dibaca melalui CLI dengan cache resource adaptif di Ringkasan OLT.
Aksi HSGQ dari beberapa user diproses bergiliran per OLT, dengan maksimal empat
permintaan menunggu selama delapan detik. Permintaan yang kedaluwarsa tidak
dijalankan. Terminal CLI yang terbuka tetap perlu ditutup sebelum aksi ONU.
Kegagalan baca sementara mempertahankan kemampuan firmware yang sudah
terverifikasi pada koneksi yang sama; setiap perubahan tetap memeriksa ulang
firmware, SN, posisi dan status ONU langsung di perangkat.
Untuk semua vendor OLT yang ONUnya sudah terintegrasi, model mengutamakan
ModelName atau ProductClass dari indeks ACS yang terverifikasi. Pemetaan GPON
memeriksa SN, sedangkan EPON memerlukan MAC antarmuka ONT yang cocok; nama
pelanggan atau description tidak digunakan untuk menebak model. Tidak ada
request ACS tambahan per baris atau summon massal. Pengaturan integrasi tetap
dihormati dan data ambigu tidak digunakan.
Jika identitas ACS tidak tersedia, data model dari OLT tetap digunakan.
ZTE/HSGQ dapat melengkapi Equipment-ID OMCI dan jarak melalui pembacaan detail
di background, maksimal dua ONU per giliran pada halaman aktif. Model native
dicache sampai 24 jam; jarak 30 menit. Cache terikat koneksi, posisi, dan SN
sehingga data tidak diwariskan ke modem pengganti. Jarak selalu pengukuran OLT,
bukan perkiraan dari koordinat pelanggan. Status dan sumber redaman tidak diubah.
Hapus wajib offline terverifikasi dan tetap mengikuti pratinjau integrasi
OLT/ACS; reboot menggunakan penanda pemeliharaan untuk mencegah tiket palsu.

Semua library vendor disertakan, tetapi keberadaan nama vendor bukan jaminan
setiap fitur firmware telah diuji. Inventory yang belum tersedia diberi status
belum terverifikasi, bukan jumlah nol. Kegagalan pembacaan mempertahankan data
terakhir dengan penanda data lama. Pemeriksaan reboot tiga pembacaan berlaku
untuk seluruh vendor terdaftar ketika inventory ONU valid tersedia. Tiket LOS
otomatis memerlukan penyebab LOS eksplisit yang terverifikasi, bukan sekadar
status Down/Offline. Tiket manual tetap dapat digunakan tanpa menunggu bukti LOS.

HIOSO 2 PON dan 4 PON dideteksi dari daftar port fisik web/CLI atau antarmuka
SNMP, bukan nama OLT atau jumlah ONU terpasang. PON kosong tetap ditampilkan
berurutan dan filter PON memakai posisi yang sama dengan inventory ONU. Bila
sumber port bertentangan, model tidak ditebak dan peringatan ditampilkan.
MAC ONU EPON tetap dibedakan dari serial GPON. Monitoring HIOSO memakai
SNMP/CLI yang didukung, dengan pelengkap web terbatas sesuai firmware; akses
web menggunakan akun CLI yang dikonfigurasi. Tombol ganti nama/reboot/hapus
tersedia setelah form native dikenali. Ganti nama diverifikasi kembali;
hapus harus offline dan hilangnya record diperiksa sesudah perintah. Reboot
memakai penanda jeda gangguan existing, bukan factory reset. Hasil ambigu tidak
dicoba ulang otomatis. Save Config memakai jalur terverifikasi yang dijelaskan
di bawah. Provisioning HIOSO belum diaktifkan. Pemeriksaan reboot HIOSO memakai
aturan lintas vendor yang sama; POWERDOWN tidak membuat tiket LOS, sedangkan
Down/Timeout tanpa penyebab pasti hanya diamati, tidak dipaksakan menjadi LOS.
MAC EPON tidak dianggap serial GPON. Penghapusan gabungan hanya memakai
kecocokan tepat MAC antarmuka ONT asli pada satu record ACS, disertai pemeriksaan
NAS, pemilik, posisi dan inform terakhir; MAC klien WiFi tidak dipakai.

**VLAN dan Profil (ZTE)**

Ikon pengaturan pada OLT membuka satu panel dengan tiga tab. Data perangkat
dibaca saat diperlukan dan dicache lima menit, maksimal 16 OLT/8 MB. Pergantian
tab, pencarian dan halaman berjalan lokal tanpa query OLT atau ACS tambahan.

- **VLAN** menampilkan jumlah dan ID VLAN asli OLT. Nama, kegunaan (manajemen,
  internet, hotspot, IPTV, VoIP atau lainnya) dan keterangan dapat diisi sebagai
  metadata billing. Isian ini tidak menambah, menghapus atau mengganti VLAN
  maupun tagging uplink pada perangkat.
- **Profil Bandwidth** menampilkan profil upload/T-CONT dan downstream asli,
  serta katalog preset upload/download yang dapat berbeda kecepatannya.
  Preset baru memakai Type 4, fixed/assured 0 dan downstream SIR 0. **Siapkan di
  OLT** memeriksa, mengonfirmasi dan membuat hanya profil yang belum ada, tanpa
  mengikat atau mengubah ONU existing. Preset dapat dipilih di Registrasi ONU;
  perubahan kecepatan/penghapusan ditahan jika masih dipakai preset PON.
  Menghapus preset katalog tidak menghapus profil fisik dari OLT.
- **Tipe ONU** menampilkan template OLT beserta kapasitas T-CONT/GEM,
  pemetaan nama model auto-learning dan vendor. Mode **Otomatis** mencocokkan
  model persis atau pemetaan yang telah disimpan, bukan menebak dari SN atau
  nama vendor. Model yang belum dikenal memakai cadangan GPON OMCI netral dan
  kapasitas fisiknya diperiksa sebelum layanan diterapkan. Pemetaan ambigu
  atau template yang hilang menahan penerapan; ONU existing tidak diubah massal.

Identifikasi WiFi 2,4/5 GHz memakai parameter radio eksplisit dalam cache ACS
untuk SN yang tepat, atau katalog model dengan spesifikasi radio terverifikasi.
Cache ACS hanya dipakai bila inform dan parameter radionya tidak lebih dari 15
menit; waktu inform baru tidak memperbarui umur parameter lama. Bukti beberapa
proyeksi digabungkan tanpa menebak band yang tidak dilaporkan. Identitas SN ganda
atau waktu yang tidak valid membuat bukti tersebut tidak dipakai.
Nama template `5G`, indeks SSID maupun jumlah klien nol bukan bukti kemampuan
radio. Data belum tersedia tetap belum terdeteksi, bukan dianggap single-band.
Pembacaan ini tidak melakukan summon atau mengubah parameter/pengaturan WiFi.
Katalog dapat dikelola Admin, Sekretaris dan Kepala Teknisi dalam cakupan NAS.
Perubahan katalog/preset ditahan selama registrasi atau penyiapan profil aktif.
Konfirmasi perangkat, revisi metadata, CSRF dan pemeriksaan izin server tetap
berlaku. Installer/updater memverifikasi modul dan aset tanpa dependency baru.

Tombol **Registrasi ONU** pada OLT ZTE membuka satu popup. Tab **Modem Baru**
menampilkan SN terdeteksi, model dan PON, dengan pencarian serta delapan ONU
per halaman. **Otorisasi** membuka pengaturan ONU di popup yang sama. VLAN,
bandwidth dan TR069 dapat memakai preset PON atau disesuaikan untuk ONU itu
saja, tanpa menimpa preset bersama. PON yang sudah otomatis tidak menerima
otorisasi manual bersamaan. Nomor ONU tetap dialokasikan server berdasarkan
posisi kosong dan identitas fisik yang dibaca ulang.

Jika SN sudah terdaftar tetapi penerapan VLAN tertahan, **Proses Terakhir**
menyediakan **Lanjutkan Layanan** pada PON otomatis. Alur ini memakai pengaturan
proses sebelumnya, memeriksa SN, posisi dan batch layanan yang sudah terpasang,
lalu meminta konfirmasi sebelum meneruskan layanan yang belum selesai.
Registrasi SN tidak diulang dan otomatis PON tetap aktif. Pilihan **Layanan
VLAN** pada editor bandwidth maupun bridge berasal dari pemetaan layanan ONU;
daftarnya baru tersedia setelah layanan terpasang, bukan dari template kosong.

Tab **Pengaturan PON** menyediakan **Registrasi Otomatis** per PON.
Fitur default nonaktif dan tidak mengubah OLT saat halaman dibuka.
Pilih PON, bandwidth dan 1-16 VLAN existing, lalu **Simpan**. Untuk
mengaktifkannya, centang registrasi otomatis, simpan, **Periksa Pengaturan**,
dan konfirmasi **Terapkan** satu kali untuk PON tersebut. Pilihan tersimpan
di server; badge menunjukkan status pengendali registrasi, bukan hanya ceklis.
Perubahan preset, koneksi OLT atau hak operator memerlukan pemeriksaan ulang.

Opsi **TR069 DHCP - VLAN100** tersedia pada preset PON ZTE, default nonaktif.
Pada **Pengaturan OLT > VLAN100 dan ACS ONU**, simpan URL ACS sekali dan
aktifkan **Otomatis VLAN100 + TR069 untuk registrasi ONU baru**. Preset PON
terpilih kemudian menyertakan VLAN100 dan memakai URL ACS OLT tersebut.
Menyimpan pengaturan ini tidak mengubah layanan ONU yang sudah terdaftar.
Untuk ONU existing, pilih tombol **+ VLAN100 / ACS** pada baris ONU, periksa
rencana, lalu pilih **Enable TR069**. Enable sekaligus menyiapkan VLAN100,
IP Host DHCP dan URL ACS. **Disable TR069** hanya mengunci status TR069;
VLAN100, IP Host, PPPoE dan layanan internet dipertahankan. Pengaturan manual
VLAN, TR069 dan URL ACS di **Registrasi ONU** tetap tersedia.
ONU tidak harus mempunyai riwayat
registrasi pada billing. Jalur VLAN100 existing dipakai kembali; jalur baru
memakai GEM/service-port kosong serta T-CONT dan profil downstream existing.
T-CONT, profil internet, binding LAN/WiFi dan registrasi SN tidak ditulis ulang.
Slot penuh, pemetaan lanjutan, IP Host yang dipakai atau URL ACS berbeda menahan
penerapan. Hasil ambigu wajib dibaca ulang dan tidak diulang otomatis.
Pada template internet lama yang memakai IP Host1, push dapat memilih IP Host
lain yang dilaporkan kosong oleh ONU. Binding internet, PPPoE, VEIP dan filter
VLAN lama dipertahankan; topologi switch selain pola yang dikenali tetap ditahan.
Isi URL CWMP ACS (bukan port NBI), pilih VLAN100 yang sudah tersedia, lalu simpan.
Jalur GEM dan service-port VLAN100 dipakai kembali, bukan dibuat ganda; WAN
Internet, LAN dan WiFi tidak diubah. Setelah pengendali registrasi diaktifkan,
ONU baru mengikuti preset tersebut. Untuk ONU lama dari riwayat registrasi,
gunakan **Terapkan TR069** pada SN yang dipilih dengan konfirmasi terpisah.
Menonaktifkan opsi menghentikan penerapan pada pendaftaran berikutnya, bukan
menghapus WAN existing. IP Host atau WAN manajemen yang ambigu/dipakai layanan
lain ditahan. Hasil konfigurasi dibaca ulang; status tersimpan tidak berarti
DHCP sudah mendapat IP atau Inform sudah diterima ACS. Dukungan firmware/model
OMCI harus diverifikasi pada perangkat; tidak ada penggantian ke WAN Internet
atau konfigurasi global sebagai jalur cadangan.
Firmware yang memisahkan status, URL ACS dan tag VLAN dalam beberapa baris
tetap dikenali sebagai satu konfigurasi TR069. Kapasitas IP Host/VEIP fisik
diperiksa; permintaan yang melampaui kemampuan atau belum pasti ditahan.
Diagnostik API tidak memuat rencana internal, kredensial atau output CLI mentah.

Registrasi dijalankan oleh server billing berdasarkan SN ONU baru yang
terdeteksi OLT. Server memilih ID kosong, memeriksa ulang SN dan posisi, lalu
menerapkan bandwidth serta VLAN preset tanpa konfirmasi per modem. Deteksi
SN tetap diperlukan; PnP/auto-authorize native tidak dijalankan bersamaan agar
kedua jalur tidak berebut pendaftaran. Server billing dan koneksi CLI ke OLT
harus tersedia untuk pendaftaran baru. ONU existing tidak dikonfigurasi ulang.

Pada PON otomatis, ONU pindahan yang SN-nya masih tercatat pada PON lama dapat
dipindahkan tanpa otorisasi ulang per modem. SN harus terdeteksi tunggal pada
PON tujuan dan registrasi lama wajib terbukti offline melalui pembacaan ulang
CLI. Konfigurasi lama dicadangkan terenkripsi sebelum satu penghapusan posisi
lama; ONU lain, pelanggan dan perangkat ACS tidak dihapus. Setelah posisi lama
hilang terverifikasi, ONU didaftarkan dengan preset PON tujuan. Posisi lama yang
online, identitas ganda, perubahan konfigurasi, atau pengiriman yang tidak pasti
tetap ditahan. Pendaftaran manual tidak menghapus registrasi lama otomatis.
Cadangan privat disimpan di `data/olt-relocations`, maksimal 128 berkas selama
30 hari; kegagalan atau batas penyimpanan menahan pemindahan, bukan melewati
cadangan. Pemindaian normal tidak menambah pembacaan detail tanpa konflik SN.

Model fisik dari discovery tetap dibedakan dari nama template konfigurasi.
Template GPON OMCI otomatis tidak menebak kemampuan WiFi berdasarkan SN atau
vendor. Kapasitas T-CONT/GEM fisik diperiksa kembali sebelum layanan diterapkan;
profil cadangan dapat dipilih pada pengaturan lanjutan. Hanya VLAN pilihan
yang dibuatkan layanan, dalam batch terbatas, tanpa membuka trunk semua VLAN
atau diam-diam memakai VLAN pertama saja.

**Daftarkan Manual** tetap tersedia pada SN yang terdeteksi. Operator memilih
SN, memeriksa preset dan menyetujui pendaftaran; alamat/nomor ONU dialokasikan
server, bukan diketik manual. Hasil yang ambigu atau gagal ditandai **Perlu
diperiksa**, tanpa mengulang mutasi secara otomatis. **Periksa Manual** dapat
melanjutkan layanan ONU milik proses sebelumnya yang sudah terdaftar: SN,
posisi, preset dan batch layanan yang lengkap wajib cocok sebelum pengiriman.
Pendaftaran yang sudah berhasil tidak diulang. Konfigurasi asing atau batch
parsial yang tidak dapat diverifikasi tetap ditahan.

Pemindaian discovery cadangan berjalan setiap 20 detik untuk satu OLT per
giliran, hanya jika ada PON dengan registrasi otomatis aktif. Modem yang sudah
terdeteksi diproses berurutan tanpa menunggu putaran 20 detik berikutnya,
maksimal delapan proses per rangkaian. Event OLT yang sah dapat membangunkan
pemeriksaan dengan jeda minimum dua detik; tidak ada otorisasi per SN pada PON
otomatis. Saat tidak ada yang aktif, tidak ada timer registrasi. Pembacaan
detail berjalan ketika ada ONU baru, bukan query per pelanggan. Riwayat dibatasi 128
record per OLT selama 30 hari; popup menampilkan status terbaru delapan SN.
Implementasi ini dibatasi ke firmware ZTE V2.1.0 yang dikenali. Registrasi dan
verifikasi layanan bukan pengujian akses internet: WAN/PPPoE dan jalur upstream
tetap harus benar. Aksi tidak mengatur akun PPPoE atau password WiFi pelanggan.

**Pemicu SNMP OLT (Opsional)**

Penerima event memakai dependency `net-snmp` yang disertakan pada instalasi dan
update. Instalasi bawaan tidak membuka port event. Contoh konfigurasi tersedia
di `deploy/fakenet-billing-olt-events.json.example`; administrator dapat
membuat `/etc/fakenet-billing-olt-events.json` dengan izin `0600`, alamat bind
LAN/VPN spesifik, port UDP di atas 1023, ID dan host OLT yang sesuai, alamat
sumber trap, serta kunci trap acak minimal 16 karakter. Jalur file dapat diubah
melalui `OLT_EVENTS_CONFIG_FILE`. File privat ini tidak ditimpa oleh updater.
Batasi firewall ke sumber OLT tersebut; jangan membuka port ke internet.

Tujuan trap pada OLT harus menunjuk ke alamat/port penerima dengan SNMPv2c dan
kunci yang sama, tanpa mengganti tujuan notifikasi lain. Dukungan dan jenis
event firmware perlu diuji di perangkat. Trap vendor ZTE atau perubahan link
hanya memicu pembacaan discovery melalui CLI: SN, posisi, preset dan izin tetap
diperiksa, bukan dipercaya dari isi paket. Sumber/kunci yang salah, paket
melebihi 8 KiB dan event beruntun dibatasi sebelum menambah pekerjaan. Tidak
ada penulisan database per paket; statistik berada di memori terbatas. Jika
event hilang, penerima gagal, atau CLI sibuk, polling cadangan tetap tersedia.
`fallbackMs` default 20000 dan dapat diatur 5000-60000 untuk instalasi yang
memerlukan cadangan lebih cepat; sesuaikan dengan kualitas jalur dan beban OLT.
PON manual, ONU online, akun internet dan pengaman relokasi tidak dilewati.

Daftar ONU membuka PON pertama dengan delapan baris per halaman. Pencarian dan
pagination tetap memakai snapshot cache PON terpilih tanpa query OLT tambahan.

**Bridge / Trunk per ONU (ZTE V2.1.0)**

Mode **Access** mengikat satu VLAN untagged ke port, sedangkan **Trunk** hanya
meneruskan daftar VLAN tagged yang dipilih. Pratinjau membandingkan binding lama
dengan perubahan pada port terpilih; perubahan mode tidak membuat WAN routing
baru. Service-port/VLAN ganda atau ambigu ditahan. VLAN management yang terbaca
dari IP-host, TR069 atau VEIP tetap dilindungi, termasuk jika bukan VLAN 100.

Ikon **Port LAN dan WiFi** pada ONU online menampilkan binding setiap
antarmuka. Satu ONU dapat mempunyai banyak binding: satu VLAN boleh dipakai pada
beberapa LAN/SSID, sementara setiap port trunk dapat membawa beberapa VLAN
terpilih. **Trunk** membawa VLAN tagged; **Bridge Access** membawa satu VLAN
untagged. Setiap antarmuka disimpan dan diverifikasi tersendiri tanpa menimpa
binding lainnya. Hasil terverifikasi memperbarui daftar tanpa membaca ulang OLT.

Pilihan **SSID WiFi** hanya memakai antarmuka yang benar-benar dilaporkan melalui
OMCI, termasuk nama SSID. Nomor indeks maupun tulisan `5G` pada nama SSID bukan
bukti band radio atau kecocokan antarmuka. Nama kosong, data ambigu dan backhaul
ditahan; kapasitas WiFi saja tidak dijadikan daftar SSID buatan. Bridge SSID
menggunakan satu VLAN access per SSID. Nama/password WiFi, radio dan SSID lain
dipertahankan serta diperiksa sebelum/sesudah penerapan. Modem yang tidak
melaporkan pemetaan SSID melalui OMCI memerlukan konfigurasi WiFi lewat ACS;
editor ini tidak menebak pemetaan indeks ACS ke OMCI.

VLAN harus sudah tersedia dalam layanan ONU. Editor tidak membuat
GEM/service-port tambahan, membuka semua VLAN, atau mengubah WAN PPPoE, WiFi,
IP-host/VEIP dan preset PON. VLAN management 100 serta VLAN management yang
teridentifikasi pada konfigurasi ONU dilindungi; binding LAN lanjutan ditahan
untuk pemeriksaan manual.

Admin, Sekretaris dan Kepala Teknisi sesuai cakupan NAS dapat membaca port,
memeriksa perubahan, lalu mengonfirmasi SN dan dampaknya. Identitas, posisi,
model fisik OMCI dan konfigurasi diperiksa ulang dalam sesi penerapan yang sama.
Hasil memerlukan kecocokan konfigurasi OLT, mode port serta whitelist VLAN yang
dibaca melalui OMCI. Dukungan bergantung pada model/firmware ONU, bukan nama
template merek. Respons yang belum dikenali atau hasil yang belum pasti ditahan
tanpa pengiriman ulang otomatis; uji trafik LAN tetap diperlukan. Penyimpanan
permanen mengikuti prosedur Save Config OLT, bukan otomatis menulis konfigurasi
global. Pembacaan hanya saat popup dipakai, dengan cache terbatas dan tanpa
scheduler baru. Saat jalur CLI sedang dipakai, pembacaan editor menunggu secara
terbatas melalui antrean per OLT; discovery memberi giliran selama editor
bekerja. Pergantian LAN/SSID menggunakan satu snapshot, sementara tombol baca
ulang mengambil data baru. Antrean berbatas waktu tidak menjalankan permintaan
yang telah kedaluwarsa. Konfigurasi yang hasilnya belum pasti tetap tidak
dikirim ulang otomatis.

Saat daftar ONU ZTE dibuka, status PON yang sedang dilihat diperiksa kembali
dengan jeda lima detik setelah pembacaan sebelumnya selesai. Hanya tabel
identitas/status PON terkait yang dibaca; pembacaan berhenti sementara ketika
tab browser tidak terlihat atau popup konfigurasi dibuka. Waktu pembacaan
ditampilkan hingga detik. Jika VPN gagal atau konfigurasi masih berjalan, data
lama diberi penanda, bukan diubah menjadi nol, LOS, atau mati listrik buatan.
Pembacaan ini hanya untuk tampilan dan tidak membuat tiket otomatis dari
snapshot parsial. Status tetap mengikuti laporan perangkat, bukan dugaan.

**Daftar ONU** langsung membuka PON pertama dari OLT yang dipilih, untuk semua
vendor. Daftar dibatasi delapan ONU per halaman, termasuk filter **Semua status**;
PON lain dibuka melalui tombol PON masing-masing, tanpa pilihan Semua PON.
Tampilan hanya memakai daftar ONU, tanpa deretan kotak nomor ONU tambahan.
Pindah PON/OLT kembali ke halaman pertama.
Jika data port belum tersedia, pembacaan seluruh ONU tidak dipakai sebagai
pengganti. **Registrasi ONU** memuat pendaftaran
manual dan otomatis, sementara **VLAN dan Profil** mengatur daftar VLAN,
bandwidth serta tipe ONU.

**Profil Bandwidth ONU** pada aksi setiap ONU menyediakan profil katalog,
pilihan standar 60/120 Mbps, atau pasangan profil upload/download best-effort
yang tersedia di OLT. Kecepatan tidak disimpulkan dari nama profil; nilai asli
dibaca ulang sebelum penerapan. Pilihan upload dan download boleh berbeda.
Editor tidak mengubah paket/harga billing pelanggan, tipe ONU, VLAN maupun
preset PON. Profil dengan reservasi bandwidth tidak dipilih otomatis.

Jika beberapa VLAN memakai satu T-CONT, perubahan upload memengaruhi batas
bersama VLAN tersebut pada ONU yang sama. Pratinjau menampilkan VLAN terdampak
dan memerlukan persetujuan tambahan. Download hanya diubah pada GEM layanan
terpilih; GEM yang dipakai beberapa layanan atau belum terpetakan ditahan.
Tidak ada penambahan T-CONT/GEM, perubahan profil global, atau Save Config OLT
otomatis. Admin, Sekretaris dan Kepala Teknisi mengikuti izin dan cakupan NAS.
Identitas SN unik, posisi, profil katalog dan konfigurasi diperiksa ulang;
hasil tidak pasti tidak dikirim ulang. Pembacaan hanya saat popup digunakan,
memakai katalog cache berbatas tanpa worker/polling baru.

Pembacaan pengaturan yang datang bersamaan untuk ONU yang sama memakai satu
sesi. Penulisan tetap berurutan: satu sesi aktif dan paling banyak empat sesi
menunggu per OLT, dengan batas tunggu delapan detik dalam anggaran permintaan.
Batas ini bukan jumlah ONU yang dapat didaftarkan. Pendaftaran otomatis
memproses ONU bertahap berdasarkan SN; perintah banyak tidak dikirim sebagai
satu script tanpa pemeriksaan. Permintaan manual yang belum dapat diterima
ditolak sebelum status diterima dikirim, dan permintaan kedaluwarsa tidak
dijalankan belakangan.

Menyimpan preset yang tidak berubah mempertahankan revisi dan status registrasi
otomatis. Kelanjutan manual menerima preset yang disimpan ulang hanya apabila
VLAN, profil dan identitas tetap sama serta batch existing terverifikasi.
Pemulihan koneksi registrasi dibatasi satu sambung ulang sebelum perintah
pertama, setelah izin/preset diperiksa ulang. Tidak mengulang perintah setelah
pembacaan parsial, mutasi, atau hasil ambigu.

**Profil bandwidth best-effort (ZTE V2.1.0)**

- Preset otomatis menggunakan batas upload 60 Mbps, T-CONT Type 4 dengan
  fixed/assured 0. Tidak menggunakan nilai dari nama profil atau mewarisi
  profil default fixed 10 Mbps.
- **Profil 60/120 Mbps** memeriksa dan membuat profil yang belum tersedia,
  tanpa menimpa profil existing, mengubah ONU atau mengaktifkan PnP. Profil
  downstream terpisah menggunakan SIR 0. Konfirmasi dan pembacaan ulang wajib.
- Pada baris ONU, ikon profil menyediakan perubahan 60/120 Mbps untuk satu
  layanan existing. VLAN, T-CONT, GEM dan service-port dipertahankan; resource
  bersama, identitas berubah atau konfigurasi gagal menahan penerapan.
- Profil dipakai ulang oleh seluruh ONU, bukan dibuat 128 kali. Batas 60/120
  Mbps adalah maksimum best-effort, bukan reservasi atau jaminan kecepatan
  serentak untuk 128 ONU. Kapasitas kartu/PON, optical budget dan uplink tetap
  harus diperiksa. Kecepatan paket pelanggan tetap mengikuti billing/RADIUS.
- Registrasi server mengikat upload dan downstream pada layanan ONU baru dan
  membaca ulang pemetaan T-CONT/GEM/VLAN. Memiliki profil saja belum berarti
  seluruh ONU sudah menggunakannya. Perubahan paket besar per ONU tidak
  menaikkan preset PON lain. Upload dibatasi agregat per T-CONT, sedangkan
  downstream dibatasi per GEM/VLAN, bukan total agregat beberapa VLAN.
- Perubahan bandwidth existing berjalan hanya saat diminta, dibatasi per OLT,
  memakai pratinjau berumur pendek dan tidak mengulang otomatis ketika hasil
  pengiriman belum pasti. Pemindaian registrasi baru terpisah dan opt-in.

Kontrol tersedia bagi Admin, Sekretaris dan Kepala Teknisi sesuai cakupan NAS.
PnP native yang masih aktif menahan registrasi server; mode global dan aturan
UNI lanjutan tidak ditimpa. Aksi tidak mematikan port PON, menghapus ONU existing
atau menyimpan konfigurasi seluruh OLT secara otomatis. Setelah hasil konfigurasi
diperiksa, penyimpanan permanen OLT tetap mengikuti prosedur **Save Config**.
Hasil dibaca ulang; pengiriman yang belum pasti tidak dicoba ulang otomatis.
Dukungan model/firmware harus diuji sebelum dipakai pada jaringan aktif;
provisioning manual existing tetap dipertahankan.

Discovery registrasi ZTE menerima nama model dengan spasi sesuai tabel native.
Modem pada PON manual tetap menunggu otorisasi; pada PON otomatis yang sudah
diterapkan, server mendaftarkan SN dan layanan dari preset tanpa accept per modem.
Menyimpan centang/preset saja belum mengaktifkan otomatis: gunakan **Periksa**,
konfirmasi PON lalu **Terapkan**. Label **Otomatis Aktif** menunjukkan status nyata
controller. SN yang masih terdaftar di posisi lain atau ganda tidak dipindahkan
atau dihapus diam-diam; periksa dan selesaikan pemetaan lamanya dahulu.
Konflik posisi yang terverifikasi terjadi sebelum perintah registrasi dapat
diperiksa ulang otomatis setelah minimal dua menit. Setiap percobaan tetap
memeriksa discovery, SN dan posisi native sebelum menulis; pengiriman ambigu
atau konfigurasi parsial tetap memerlukan pemeriksaan manual tanpa replay.

Model dan bar CPU/RAM ada pada **Ringkasan**. Pembacaan resource terpisah dari
inventory ONU: default 30 detik, menjadi 15 detik setelah tiga respons cepat,
atau 60 detik pada respons lambat. Penyesuaian mengikuti durasi respons, bukan
menebak LAN/VPN dari alamat privat. Kegagalan diberi jeda bertahap 30 detik
hingga lima menit tanpa mengganti nilai terakhir menjadi nol. Maksimal dua OLT
dibaca bersamaan; sesi console, operasi CLI dan pembacaan inventory diprioritaskan.

Ringkasan memperbarui bar dari cache bersama setiap 10 detik saat halaman aktif,
tanpa merender ulang halaman atau menambah pembacaan perangkat per pengguna.
Polling browser dijeda saat halaman tersembunyi atau dialog terbuka dan dihentikan
ketika meninggalkan menu/logout. Sampel terakhir disimpan pada memori terbatas
dan Redis bila aktif; tidak menambah tabel/history database. Model dicache 24 jam.
Membuka daftar PON/ONU tidak memicu pembacaan sistem baru. CPU/RAM CDATA, ZTE dan
HSGQ memakai perintah CLI terverifikasi; HIOSO mempertahankan pembacaan web yang
didukung. Model vendor lain dapat dilengkapi melalui SNMP tanpa mengarang CPU/RAM.
Data tidak tersedia tetap `-`, data lama diberi penanda, dan seri fisik tidak
ditebak dari nama atau jumlah port.
Keluarga firmware yang tersedia tanpa seri fisik dibedakan melalui tooltip.

SNMP/Telnet diprioritaskan untuk data dan perintah yang terverifikasi didukung
perangkat. Web hanya melengkapi field yang tidak tersedia atau menjadi cadangan
sebelum perintah dikirim. Perintah dengan hasil pengiriman ambigu tidak diulang
otomatis melalui jalur lain.

Reboot/hapus ONU HIOSO memakai CLI bila syntax bantuan firmware dikenali.
Target selalu terikat ke OLT, PON, nomor ONU dan MAC; tabel dibaca ulang dalam
sesi yang sama sebelum perubahan. Hapus memerlukan status offline, dan tabel
sesudahnya harus terverifikasi. MAC/SN ganda, pindah posisi, status tidak jelas
atau hasil ambigu ditahan, bukan diteruskan ke ONU lain atau diulang lewat web.

Save Config HIOSO memprioritaskan Telnet bila bantuan firmware membuktikan
perintahnya; form web native yang dikenali menjadi cadangan. Aksi ini
memerlukan konfirmasi nama OLT dan menyimpan konfigurasi berjalan, bukan reboot
atau reset. Pengiriman dibatasi satu kali dengan jeda ulang satu menit; hasil
yang belum terkonfirmasi tidak otomatis dicoba ulang. Model/firmware lain tetap
terkunci bila jalur penyimpanannya belum dikenali.

Daftar **Daftar ONU** membaca satu OLT yang dipilih, bukan gabungan seluruh ONU.
Ringkasan boleh menampilkan total cache antar-OLT, tetapi masuk ke daftar akan
memilih satu OLT. Filter/pagination dikerjakan pada snapshot lokal; perangkat
OLT tidak dihubungi saat mengetik pencarian atau berpindah halaman. Pengayaan
pelanggan dilakukan setelah pagination bila tidak ada pencarian. Daftar tiket
tidak melakukan polling perangkat; popup detail memakai cache identitas dan
menggabungkan lookup ACS berulang untuk identitas sama selama paling lama
30 detik, tetap dengan validasi role, NAS dan kepemilikan terbaru.

Integrasi EPON opsional memerlukan MAC ONU yang persis cocok dengan satu MAC
antarmuka milik ONT pada ACS, satu posisi OLT, inform terbaru, akun dan NAS yang
sesuai. MAC perangkat klien WiFi/LAN, description dan kemiripan nama tidak
dipakai sebagai bukti. Konflik, modem pindah dan sumber tidak tersedia tidak
menimpa member; penautan manual tetap tersedia.

Library memakai kredensial terenkripsi dan poller/cache billing yang sama,
tanpa aplikasi, database atau scheduler tambahan. SSH memakai dependency yang
dipasang oleh installer/updater. Vendor baru dibatasi baca-saja di factory,
API dan transport: raw command dari browser tidak diterima, target host/port
dikunci, respons dan waktu dibatasi, serta pengayaan per-ONU massal tidak
dijalankan saat membuka halaman. CDATA lama tidak dialihkan ke driver percobaan.

Reboot melalui menu OLT, GenieACS dan WifiKu diberi penanda **Reboot terencana**
selama lima menit. LOS sesaat pada perangkat yang tepat tidak membuat tiket/WA
gangguan otomatis. Penanda tetap tersimpan saat service restart, tidak mengubah
status modem asli, tidak menyelesaikan tiket lama secara paksa dan tidak
memperpanjang jeda karena klik berulang. Jika LOS menetap setelah jeda, tiket
dibuat kembali berdasarkan pembacaan OLT baru, bukan cache sewaktu reboot.
Reboot langsung dari web/tombol fisik modem tidak dapat diketahui sebagai aksi
terencana oleh billing; gangguan yang tidak diberi penanda tetap mengikuti
deteksi biasa. Tidak ada polling atau scan modem tambahan untuk mekanisme ini.

Jika integrasi aktif, tombol **Hapus** pada ONU memeriksa OLT dan ACS berdasarkan
SN yang sama. OLT dihapus lebih dahulu; ACS hanya dihapus setelah keberhasilan
OLT terverifikasi. Record yang terbukti sudah tidak ada dilewati, tetapi timeout
bukan bukti data tidak ada. ONU masih online atau identitas ambigu ditahan;
ACS yang masih menerima inform atau terdeteksi digunakan di posisi lain tetap
dipertahankan. Hasil kedua tahap ditampilkan di popup. Jika ACS belum berhasil,
gunakan **Periksa Ulang** untuk melanjutkan tahap yang belum selesai.
Integrasi nonaktif berarti penghapusan hanya di OLT. Aksi ini tidak menghapus
member, akun RADIUS, invoice, pembayaran atau tiket, tidak mereset modem dan
tidak menjalankan provisioning pasang baru. Mode dev terisolasi tetap simulasi.
Teknisi cukup memperbaiki data asli ACS/OLT; tidak wajib menautkan ONU satu per
satu. Khusus pencocokan otomatis ini, kedua integrasi harus aktif dan dapat dibaca.
Tanpa salah satunya, tiket manual, laporan WifiKu dan pemetaan manual tetap bisa
digunakan. Nama, kontak, alamat, koordinat dan ODP berasal dari member, bukan
description OLT. SN/akun ambigu, NAS berbeda, modem pengganti dan pemetaan yang
bertentangan tidak ditebak. Pemilik tiket yang sudah tercatat tidak dipindahkan
ke pelanggan baru ketika modem digunakan kembali.

Identitas ACS dibaca satu batch ringkas paling cepat setiap 3 menit, memakai loop
OLT yang sudah ada. Cache otomatis kedaluwarsa setelah 5 menit; sumber gagal
tidak dipakai untuk membuka data pelanggan. Maksimal 10.000 identitas, respons
8 MiB dan timeout 4 detik. Daftar ONU tidak melakukan request ACS per baris,
tidak membaca password/host/WiFi dan tidak mengubah parameter, jadwal billing,
invoice maupun konfigurasi modem. Cache ini tidak menambah riwayat database.

Di OLT, kolom **Pelanggan / Description** mengutamakan nama member terverifikasi.
Description asli CDATA ditampilkan terpisah, beserta SN dan ikon pensil untuk
mengedit description tersebut. Awalan lokasi otomatis `gpon ... onu ...` tidak
ditampilkan sebagai description. Form edit membaca nilai asli melalui CLI hanya
saat dibuka, bukan per ONU saat daftar dimuat; SN dan description lama diperiksa
kembali sebelum menyimpan. Description bukan bukti kepemilikan pelanggan;
identitas yang belum cocok ditampilkan `-`. Kolom ODP menggunakan pemetaan
yang tersedia, tanpa menambah kolom akun internet. Serial dan description lama
diverifikasi sebelum perintah dikirim; keberhasilan memerlukan pembacaan balik.
Perubahan ini tidak mengganti nama member, akun PPPoE atau WiFi. Perintah tidak
melakukan reboot/hapus ONU maupun global save konfigurasi OLT.

Di status setiap ONU, **Terakhir aktif** menunjukkan waktu terakhir terpantau
online oleh billing, bukan waktu polling saat ONU offline. Waktu disimpan dalam
snapshot/cache OLT yang sudah ada dan dipertahankan selama pemantauan berjalan.
Pencocokan riwayat memakai SN, bukan nomor ONU yang dapat dipakai ulang. Data
yang belum pernah terpantau online tetap `-`; riwayat sebelum fitur aktif tidak
dibuat-buat. Tidak ada tambahan polling SNMP, jadwal, atau tabel riwayat per sesi.

Form **Buat Tiket** mencakup gangguan, permintaan dan **Pasang baru (PSB)**, tanpa
pilihan NAS/OLT yang wajib. Pelanggan terdaftar dapat dicari untuk mengambil NAS
dari data akun secara otomatis; pemohon baru tetap bisa dibuat tanpa pemetaan.
Tiket yang belum dipetakan tidak memberi akses ke konfigurasi NAS/OLT. Teknisi
berwenang mengambil tiket melalui tautan WhatsApp, lalu mencatat progres. PSB
tidak otomatis membuat member, akun atau invoice dan tidak langsung menambah
statistik pelanggan baru. Pesan gangguan mengutamakan nama pelanggan/description
dan lokasi; OLT/PON hanya menjadi referensi ringkas. Kebijakan jeda dan deduplikasi
WhatsApp tetap berlaku.

Pesan WhatsApp permintaan menampilkan nama, kontak, alamat lengkap dan tautan
arah pelanggan dari koordinat member, tanpa baris NAS. Pemetaan dan filter NAS
di aplikasi tetap tersedia. Data kontak tiket lama juga dibaca dari member
yang tertaut; koordinat kosong atau `0,0` tidak dibuat menjadi petunjuk arah.
Pemohon baru dapat diberi koordinat opsional saat tiket dibuat oleh petugas.

Di WifiKu, satu pilihan kategori sudah menentukan gangguan atau permintaan.
Pelanggan melihat perkembangan layanan dari laporan diterima, petugas ditugaskan,
menuju lokasi, pemeriksaan, penanganan sampai selesai. Petugas dapat langsung
memilih tahap yang sesuai tanpa wajib melewati semua tahap atau mengisi catatan.
Keterangan progres/alasan untuk pelanggan tersedia langsung pada form progres
dan edit tiket, lalu tampil pada perkembangan layanan di WifiKu. Jika belum ada
keterangan khusus, tahap penanganan tetap disertai penjelasan singkat. Catatan
privat petugas dipisahkan dan tidak otomatis dipublikasikan. Pembaruan memakai refresh tiket yang
sudah ada, tanpa polling modem atau pesan WhatsApp progres tambahan.

Detail tiket menyediakan ringkasan pelanggan/ID member, akun internet dan status
layanan, modem/SN, serta jaringan **OLT, PON, ODP** tanpa nomor ONU. Pencocokan
menggunakan SN dan akun RADIUS yang tepat; identitas ambigu atau berbeda NAS
tidak dipaksakan. Jika ACS/OLT/ODP belum tersedia, kolom terkait tetap `-`.
Pembacaan jaringan dimuat terpisah saat detail dibuka, memakai cache dan snapshot
OLT yang sudah ada. Tidak ada summon massal, pengubahan binding pelanggan,
parameter modem, atau tambahan polling OLT. Description asli tidak otomatis
diganti mengikuti nama member.

Di WifiKu, bantuan pelanggan memakai daftar **Laporan Saya**, dengan dua tab
**Aktif / Selesai**. Detail mengutamakan status aktual, keterangan terbaru dan
petugas yang menangani. Riwayat penanganan serta pesan lama dapat dibuka bila
diperlukan; kolom balasan tetap terjangkau tanpa scroll percakapan berlapis.
Status **Menunggu konfirmasi Anda** menandakan pelanggan perlu membalas petugas.
Setelah pelanggan membalas, **Balasan Anda diterima** ditampilkan sambil menunggu
tinjauan petugas, bukan menganggap kunjungan atau perbaikan otomatis selesai.
Laporan selesai tetap menjadi riwayat; laporan lanjutan dibuat melalui form baru,
bukan membuka ulang tiket lama secara otomatis. Pengajuan kategori yang masih
aktif diteruskan ke laporan yang sama, tanpa membuat tiket atau notifikasi ganda.

Tanda dibaca dibatasi hingga versi laporan yang sudah ditampilkan. Pembaruan
petugas yang masuk bersamaan tetap ditandai belum dibaca. Di sisi petugas,
keterangan laporan tampil sebelum pembaruan status; detail modem/jaringan dan
riwayat privat disimpan dalam bagian yang dapat dibuka. Status perjalanan hanya
dipilih secara sengaja, bukan menjadi pilihan otomatis setelah mengambil tiket.
Alur ini tidak mengubah jadwal billing, antrean WhatsApp, penutupan LOS otomatis,
pemetaan pelanggan, atau konfigurasi modem.

## Manajemen Aset

Manajemen Aset dipakai untuk mencatat perangkat, tools, dan stok barang yang umum dipakai operasional ISP/RT-RW Net. Menu ini memisahkan aset tetap dan inventaris stok agar perangkat server, router, switch, OLT/ONU cadangan, alat kerja teknisi, modem, splitter, adaptor, patchcord, barrel FO, selongsong, solasi, baterai, dan barang habis pakai lain dapat dipantau rapi.

Inventaris memiliki master stok dan mutasi masuk/keluar. Saat teknisi atau admin mengambil barang untuk pemasangan, perbaikan, atau penggantian perangkat, stok dapat dikurangi dari aplikasi dan tercatat siapa yang melakukan update. Jika stok ditambah dari pembelian atau pengembalian barang, mutasi masuk ikut tersimpan. Laporan stok inventaris membantu melihat pergerakan barang tanpa mencampurnya dengan laporan keuangan utama.

Aset digunakan untuk barang yang perlu dilacak kondisinya, misalnya perangkat di server, perangkat jaringan, atau tools kerja. Status seperti baik, rusak, hilang, atau perlu pengecekan dapat dipakai sebagai dasar notifikasi. Jika ada barang rusak/hilang atau stok inventaris hampir habis, aplikasi menampilkan notifikasi untuk role yang berwenang agar pengadaan atau perbaikan bisa cepat ditindaklanjuti.

Role barang dapat disesuaikan: teknisi dapat mengelola kebutuhan lapangan, admin dapat mengaudit dan mengatur master data, sedangkan role lain hanya melihat sesuai izin. Data aset dan inventaris ikut dalam backup aplikasi sehingga tetap aman saat pindah mesin atau restore.

## Port Default

| Service | Port | Keterangan |
| --- | ---: | --- |
| Billing admin | 8891 | Aplikasi utama |
| Isolir | 8892 | Web pelanggan isolir |
| Voucher | 8893 | Web beli voucher |
| WifiKu | 8894 | Portal pelanggan |
| WAHA lokal | 8895 | Whatsapp API lokal, bind ke 127.0.0.1 |
| GenieACS CWMP | 7547 | Inform CPE/ONU, perlu dijangkau perangkat |
| GenieACS NBI | 7557 | API internal Billing, bind ke 127.0.0.1 |
| GenieACS FS | 7567 | File server perangkat, buka hanya bila dibutuhkan CPE |
| GenieACS UI | 3001 | Antarmuka admin ACS; lindungi dengan firewall/VPN/HTTPS |
| MongoDB GenieACS | 27017 | Database lokal ACS, bind ke 127.0.0.1 |

Contoh subdomain:

- `billing.example.net` -> `SERVER:8891`
- `isolir.example.net` -> `SERVER:8892`
- `voucher.example.net` -> `SERVER:8893`
- `wifiku.example.net` -> `SERVER:8894`

## Portal Isolir

- Redirect lokal menggunakan `http://IP-BILLING:8892/isolir`. Nama, nomor invoice, periode, jatuh tempo, total, dan tombol bayar dibaca dari pelanggan pada koneksi tersebut. Pembayaran lokal tetap melalui server lokal.
- Identifikasi otomatis membutuhkan IP asli pelanggan dan accounting RADIUS yang masih valid. Jangan masquerade koneksi pelanggan ke portal lokal. Aktifkan interim accounting di MikroTik, misalnya `/ppp aaa set accounting=yes interim-update=5m`; jangan menganggap sesi lama yang tidak diperbarui sebagai bukti pelanggan masih terhubung.
- Untuk portal HTTPS, gunakan panduan isolir mode HTTPS di billing. Router mengenalkan koneksi melalui portal lokal dahulu, lalu `?secure=1` meneruskan pelanggan ke domain menggunakan token invoice bertanda tangan yang berlaku lima menit. Domain langsung di belakang NAT/Cloudflare tidak dapat mengetahui IP PPP privat tanpa langkah ini.
- Isolir manual tetap meminta konfirmasi admin. Tagihan terakhir akun terminated dapat dibayar; akun terminated manual tetap membutuhkan aktivasi admin, sedangkan terminated otomatis billing dapat pulih setelah seluruh tunggakan lunas.

Alamat publik dan proxy tepercaya dapat diatur melalui file backend privat:

```bash
sudo cp -n /opt/fakenet-billing/deploy/fakenet-billing-isolir-context.env.example /etc/fakenet-billing-isolir-context.env
sudo chmod 600 /etc/fakenet-billing-isolir-context.env
sudo nano /etc/fakenet-billing-isolir-context.env
```

Aktifkan hanya baris yang diperlukan, dengan alamat instalasi sendiri:

```ini
ISOLIR_PUBLIC_URL=https://isolir.example.net/isolir
PAYMENT_PUBLIC_URL=https://billing.example.net/payment-invoice.html
SUBWEB_TRUSTED_PROXY_IPS=192.0.2.10
```

`SUBWEB_TRUSTED_PROXY_IPS` berisi IP peer reverse proxy/tunnel yang benar-benar menghubungi subweb, bukan subnet pelanggan atau daftar IP pengguna. Peer loopback sudah dipercaya secara bawaan. Untuk tunnel pada CT/mesin terpisah atau container, masukkan IP peer origin yang sebenarnya; pisahkan beberapa IP dengan koma. Sesuaikan ini sebelum memuat versi baru bila proxy tidak berasal dari loopback, agar header IP dan HTTPS tetap dikenali tanpa mempercayai header buatan klien.

Setelah perubahan konfigurasi, restart billing dan subweb:

```bash
sudo systemctl restart fakenet-billing fakenet-billing-isolir fakenet-billing-voucher fakenet-billing-wifiku
```

Contoh konfigurasi repository tidak aktif secara otomatis. Updater mempertahankan dan membackup file privat; uninstall total menghapusnya. Perubahan aplikasi tidak otomatis mengganti rule router atau memutus pelanggan di instalasi lain.

## Kebutuhan Sistem

Paket otomatis untuk Ubuntu 24.04 LTS dan Debian 12:

- Linux x86_64/arm64
- Node.js 20.9+ (disarankan 22 LTS)
- npm
- PostgreSQL
- Redis sebagai cache dan backend antrean BullMQ
- FreeRADIUS dan FreeRADIUS utilities untuk CoA/kick session
- SNMP client tools untuk monitoring NAS dan pelanggan online
- Docker untuk WAHA dan MongoDB GenieACS bawaan
- GenieACS 1.2.16; jika paket `genieacs` tersedia dari apt repository OS maka dipakai lebih dulu, jika tidak tersedia installer fallback ke npm global
- MongoDB 7 untuk GenieACS bawaan; dijalankan lewat container lokal dan hanya bind ke `127.0.0.1`
- Git, curl, rsync, tar, gzip, procps, dan iproute

### Spesifikasi Minimal dan Rekomendasi

Spesifikasi berikut adalah acuan praktis agar aplikasi nyaman dipakai. Angka sebenarnya tetap bergantung pada jumlah pelanggan, jumlah invoice/transaksi, aktif tidaknya Whatsapp Gateway, payment gateway, SNMP polling, dan GenieACS.

| Skenario | CPU | RAM | Storage | Catatan |
| --- | ---: | ---: | ---: | --- |
| Demo/lab billing core | 1 vCPU | 2 GB | 20 GB SSD | Gunakan `INSTALL_GENIEACS=0`. Cocok untuk demo, uji fitur, dan data kecil. |
| Produksi kecil tanpa GenieACS lokal | 2 vCPU | 4 GB | 40 GB SSD | Cocok untuk billing, FreeRADIUS, PostgreSQL, Redis, WAHA, laporan, voucher, dan payment gateway ringan. |
| Produksi sampai sekitar 1.000 PPP-DHCP + 50 Hotspot aktif tanpa GenieACS lokal | 2-4 vCPU | 4 GB | 60 GB SSD | Disarankan memakai SSD, Redis aktif, dan tidak menjalankan service lain yang berat di mesin yang sama. |
| Produksi dengan GenieACS lokal sampai sekitar 1.000 ONU/CPE | 4 vCPU | 8 GB | 100 GB SSD | GenieACS memakai MongoDB dan proses tambahan. Lebih aman dipisah atau RAM dinaikkan jika data perangkat besar. |
| Produksi lebih besar atau beberapa NAS padat | 4-8 vCPU | 8-16 GB | 150 GB+ SSD/NVMe | Pertimbangkan pisah database/GenieACS, backup terjadwal, dan monitoring resource. |

RAM 1 GB tidak direkomendasikan untuk instalasi penuh. Billing core mungkin masih bisa berjalan untuk uji coba kecil, tetapi kombinasi PostgreSQL, FreeRADIUS, Redis, WAHA, Docker, GenieACS, dan MongoDB dapat membuat VM kehabisan memori, load tinggi, service lambat, atau browser menampilkan `Failed to fetch`. Untuk mesin kecil, jalankan instalasi ringan:

```bash
sudo INSTALL_GENIEACS=0 bash install.sh
```

Jika tetap membutuhkan GenieACS, gunakan ACS existing atau siapkan VM dengan resource sesuai tabel di atas. NBI GenieACS tetap disarankan hanya listen di localhost atau jaringan privat/VPN, bukan dibuka langsung ke internet.

### Catatan CT/LXC

Container CT/LXC tidak direkomendasikan untuk instalasi penuh jika GenieACS lokal ikut dipakai. Billing core masih dapat dipakai di CT/LXC untuk kebutuhan ringan, tetapi GenieACS membutuhkan MongoDB, Docker/nesting, proses Node tambahan, dan I/O storage yang lebih stabil. Pada CT/LXC yang resource atau nesting-nya tidak ideal, gejala yang umum muncul adalah load tinggi, service stuck, SSH lambat, atau browser menampilkan `Failed to fetch`.

Untuk CT/LXC, gunakan mode ringan tanpa GenieACS lokal:

```bash
sudo INSTALL_GENIEACS=0 bash install.sh
```

Untuk instalasi penuh dengan GenieACS lokal, gunakan VM biasa. Rekomendasi minimalnya 2 vCPU dan 4 GB RAM, lebih aman 4 vCPU dan 8 GB RAM jika jumlah ONU/CPE besar.

`install.sh` dan updater hanya mendukung **Ubuntu 24.04 LTS dan Debian 12** dengan `apt` dan systemd. Versi/distro lain ditolak sebelum perubahan sistem; uninstall tetap dapat membersihkan instalasi lama.

## Install

Jalankan dari folder project:

```bash
sudo bash install.sh
```

Default install ke:

```bash
/opt/fakenet-billing
```

Yang dikerjakan otomatis oleh `install.sh`:

- Install paket OS yang dibutuhkan: Node.js 20.9+ (disarankan 22 LTS), npm, PostgreSQL, Redis, FreeRADIUS, FreeRADIUS utilities, SNMP tools, Docker, Git, curl, rsync, tar, gzip, procps, iproute, dan Tesseract OCR.
- Jika Node.js bawaan sistem terlalu lama, installer mencoba memasang Node.js 22 LTS dari repository NodeSource.
- Copy source aplikasi ke `/opt/fakenet-billing` tanpa membawa data runtime.
- Install dependency Node dari `package-lock.json`.
- Memasang dan memverifikasi BullMQ; antrean WhatsApp memakai Redis yang sama tanpa field konfigurasi tambahan di UI.
- Memasang dan memverifikasi Web Push; kunci VAPID dibuat otomatis saat dipakai pertama kali dan disimpan persisten di `data/`.
- Memvalidasi kelengkapan source, lockfile, service worker, manifest, SQL FreeRADIUS, helper command, dan unit service sebelum instalasi dilanjutkan.
- Membuat `/etc/fakenet-billing.env` dan `/etc/fakenet-billing-waha.env`.
- Membuat `/etc/fakenet-billing-genieacs.env` dengan permission `600` dan secret JWT acak hanya jika mesin belum memiliki GenieACS existing.
- Membuat password random untuk database aplikasi, database Radius, dan WAHA.
- Membuat database PostgreSQL `fakenet_billing` dan `radius`.
- Membuat schema FreeRADIUS dasar: `nas`, `radcheck`, `radreply`, `radusergroup`, `radgroupcheck`, `radgroupreply`, dan `radacct`.
- Mengaktifkan konfigurasi SQL PostgreSQL FreeRADIUS, termasuk `read_clients = yes` agar NAS dari aplikasi dibaca sebagai client Radius.
- Memasang service Billing, Isolir, Voucher, WifiKu, Radius Connector, dan WAHA.
- Memasang GenieACS CWMP/NBI/FS/UI, MongoDB persisten, akun awal, autentikasi Inform, serta Virtual Parameters redaman dan suhu jika belum ada GenieACS existing yang terdeteksi. Pada Ubuntu/Debian, installer mencoba paket apt `genieacs` lebih dulu jika tersedia, lalu fallback ke npm jika tidak tersedia.
- Mengunci GenieACS NBI dan MongoDB ke localhost agar API/database tidak terbuka ke jaringan.
- Memasang command stack `fakenet-billing-stack`.
- Menyesuaikan unit systemd Debian/Ubuntu yang dipakai.
- Menjalankan health check aplikasi dan worker BullMQ sebelum instalasi dinyatakan selesai.
- Menjalankan health check GenieACS UI/NBI pada instalasi GenieACS bawaan billing, serta bootstrap Virtual Parameters pada GenieACS existing jika NBI localhost tersedia.

Yang tetap perlu diatur setelah install:

- Aktivasi aplikasi jika diminta oleh penyedia.
- Domain/subdomain publik dan HTTPS reverse proxy jika aplikasi dipublish ke internet.
- HTTPS wajib untuk notifikasi pembayaran pada Chrome/mobile. Pada iPhone/iPad, portal perlu ditambahkan ke Home Screen agar Web Push tersedia.
- Payment gateway merchant key, private key, dan callback domain.
- Scan Whatsapp API Gateway dari menu aplikasi.
- NAS, secret Radius, SNMP community, profile PPP-DHCP/Hotspot, dan rule MikroTik.

Env utama:

```bash
/etc/fakenet-billing.env
/etc/fakenet-billing-waha.env
/etc/fakenet-billing-genieacs.env
```

### GenieACS Lokal

Instalasi baru pada mesin kosong memasang GenieACS lokal secara default. MongoDB dijalankan dalam container dengan data persisten di `/opt/fakenet-billing-genieacs/mongodb`; proses CWMP, NBI, FS, dan UI berjalan sebagai user sistem `genieacs`.

Port UI untuk instalasi baru adalah `3001`. Port existing yang tercatat dalam
`GENIEACS_UI_PORT` tetap digunakan ketika update atau repair; update tidak
memindahkan port diam-diam. Port UI berbeda dari Inform CPE (`7547`) dan NBI
lokal (`7557`). Perubahan port UI tidak memerlukan penggantian URL Inform modem.

Jika installer menemukan GenieACS existing dari service, proses, atau port default `7547/7557/7567/7568`, instalasi GenieACS bawaan billing akan dilewati otomatis supaya tidak konflik dengan ACS yang sudah berjalan. Unit service bawaan billing yang sempat tertinggal akan di-stop, di-disable, dan dibersihkan dari systemd, tanpa menghapus data ACS existing. Aplikasi billing tetap diinstall normal. Jika service `genieacs-nbi` tersedia, installer mencoba mengunci NBI existing ke `127.0.0.1:7557`; billing akan memakai URL tersebut sebagai default. Jika topologi ACS berbeda, isi URL NBI dari menu `GenieACS > Pengaturan`.

Installer menulis marker `GENIEACS_SOURCE` dan `FAKENET_BUNDLED_GENIEACS` di `/etc/fakenet-billing.env`. Helper `fakenet-billing-stack` hanya akan start/restart service GenieACS bawaan jika marker tersebut menunjukkan instalasi `bundled`, sehingga update web tidak memaksa ACS bawaan pada mesin yang sudah punya GenieACS sendiri.

Konfigurasi awal:

| Komponen | Nilai awal |
| --- | --- |
| Login UI | Sama dengan akun awal billing; password acak ditampilkan installer |
| Inform CPE | `admin` / `1sampai10` |
| URL Inform | `http://IP-SERVER:7547` |
| Web UI instalasi baru | `http://IP-SERVER:3001` |
| NBI untuk Billing | `http://127.0.0.1:7557` |

Virtual Parameters `RXPower`, `gettemp`, `wanVlan`, `wifiSsid24`, dan `wifiSsid5` dipasang bersama provision harian agar aplikasi dapat membaca redaman, suhu, VLAN WAN, dan SSID dari beberapa keluarga ONU termasuk beberapa modem CDATA/CDTC FDxxx. Nilai tetap berasal dari parameter perangkat yang tersedia di GenieACS; perangkat yang tidak mengekspos parameter terkait akan tampil kosong.

Pada instalasi ACS baru, provision harian milik billing diaktifkan setelah akun
UI dan autentikasi Inform berhasil disiapkan. Pengamanan Inform dipasang setelah
inisialisasi, bukan sebelumnya. Pada ACS existing, akun, autentikasi dan kebijakan
aktif/nonaktif preset yang sudah ada tetap dipertahankan. Jika dibutuhkan,
`GENIEACS_AUTO_VP_PROVISION=0` menonaktifkan preset harian milik billing.
Pada pembaruan ACS bawaan yang sudah diinisialisasi, aturan Inform yang ada
juga dipertahankan, termasuk mode tanpa autentikasi. Akun Inform awal tidak
dipasang ulang untuk menimpa kebijakan operator.
Shell MongoDB untuk ACS bawaan dapat memakai `mongosh` dalam container miliknya;
tidak perlu memasang shell MongoDB terpisah pada host.

#### Template Web GenieACS

Repository menyertakan template **generik** untuk web GenieACS pada ACS yang baru
diinisialisasi, bukan salinan konfigurasi atau data dari server tertentu:

| Bagian | Isi |
| --- | --- |
| Daftar perangkat | Serial, model, PPPoE, IP TR069, redaman, suhu, klien aktif, inform terakhir, dan tag |
| Ringkasan perangkat | Identitas, firmware, akun/IP, mode PON, redaman, suhu, uptime, klien aktif, dan Summon |
| WAN | Koneksi PPP/IP mengikuti instance perangkat, termasuk tabel TR098 dan TR181 |
| WiFi | SSID, status, keamanan, kanal, serta radio yang benar-benar dilaporkan modem |
| Perangkat LAN/WiFi | Nama perangkat, IP, MAC, status aktif, antarmuka, dan port LAN jika tersedia |
| Kredensial | Bagian tertutup untuk admin modem, PPPoE dan kunci WiFi; tidak ditampilkan di daftar perangkat |
| Diagnostik | Fault, aksi perangkat, lalu **Semua Parameter** di bagian paling bawah |

Tabel lebar dapat digeser di dalam bagiannya. Template memakai komponen native
GenieACS 1.2, tanpa JavaScript pihak ketiga, indeks WAN/SSID tetap, polling tambahan
atau perubahan konfigurasi CPE otomatis. Status inform bukan jaminan koneksi
internet pelanggan. Kelengkapan data tetap mengikuti firmware, parameter yang
diekspos, dan Inform perangkat; parameter kosong tidak diganti nilai perkiraan.

Template hanya dipasang setelah inisialisasi ACS baru berhasil. **ACS existing,
termasuk yang dahulu dipasang installer ini, tidak ditimpa template saat update**;
akun, layout kustom dan data modem dipertahankan. Virtual Parameters billing tetap
ikut diverifikasi/diperbarui secara terpisah. Login UI harus dilindungi dan hak
aksesnya dibatasi karena parameter native dapat memuat kredensial perangkat.

### Pemeriksaan Install Dan Update

`bash install.sh preflight` memeriksa OS, kelengkapan source, CPU, RAM, disk dan
konflik port aplikasi tanpa memasang paket. MongoDB 7 pada x86_64 memerlukan AVX;
gunakan CPU host/passthrough pada VM yang mendukung. Default instalasi lengkap
memerlukan minimal 6 GB disk kosong untuk tahap awal; kebutuhan produksi tetap
mengikuti tabel spesifikasi. Preflight bukan pengganti uji unduhan paket.

Installer dan updater menggunakan satu manifest `deploy/release-files.list`.
Tes rilis menolak berkas Git yang tertinggal, sedangkan validasi runtime memeriksa
versi/lockfile/changelog, dependency dan modul/aset yang diperlukan. Data, `.env`,
session WA dan konfigurasi privat bukan bagian payload rilis.

Bootstrap ACS baru menunggu pembaruan cache akun GenieACS sebelum melanjutkan
login dan pemasangan parameter. Penantian dibatasi; akun ACS existing tidak
direset atau dicoba menggunakan password bawaan. Saat template generik pertama
kali dipasang, konfigurasi tampilan awal dicadangkan lalu diganti dalam urutan
yang tidak mencampur struktur lama dan baru. Jika gagal, tampilan awal dipulihkan.

Untuk pengembang, tersedia pengujian integrasi ACS kosong:

```bash
npm run test:genieacs-install
```

Pengujian ini memerlukan Node.js/npm, Docker aktif, internet dan sekitar 1 GB RAM
kosong. GenieACS dipasang di direktori sementara, MongoDB dijalankan dalam
container uji dengan port localhost acak dan memori dibatasi. Tes memverifikasi
login, 26 Virtual Parameters, template awal dan pengulangan bootstrap tanpa
mengubah tampilan existing. Container/direktori uji dibersihkan setelah selesai.
Helper Mongo/UI host sengaja tidak dijalankan; tidak mengakses modem atau data
ACS existing. Tes ini bukan pengganti uji penuh systemd pada VM baru.

Update menyiapkan source serta dependency di staging, membuat backup, menunggu
pesan WA aktif selesai, lalu menghentikan hanya service billing terkait untuk
aktivasi. ACS existing dan gateway WA tidak direstart paksa. Pemeriksaan akhir
mencakup empat portal, versi aplikasi, tabel PostgreSQL billing/RADIUS, Redis,
dependency antrean, konfigurasi FreeRADIUS, serta definisi Virtual Parameters.
Jika aktivasi gagal, kode dan dependency lama dipulihkan; transaksi dan database
tidak ditimpa dengan backup lama. Backup pemulihan tetap tersedia secara privat.

Pemeriksaan ini tidak mengklaim modem sudah menerima Inform, akses internet sudah
berjalan, atau WA sudah tertaut. Tetap tambahkan NAS/profile, arahkan Inform CPE,
aktifkan layanan yang diperlukan dan uji satu pelanggan. UI ACS dan port admin
harus dibatasi melalui firewall/VPN/HTTPS; installer tidak membuka firewall umum.

Bootstrap installer dan updater hanya melakukan upsert Virtual Parameters yang dimiliki billing. Virtual Parameters, preset, provision, dan konfigurasi UI existing yang tidak dimiliki billing tidak dihapus atau ditulis ulang. Sinkronisasi diverifikasi kembali melalui NBI sebelum proses dinyatakan berhasil.

Skrip bawaan versi sebelumnya dikenali melalui hash rilis. Jika nama parameter
bawaan telah diubah menjadi skrip kustom, updater mempertahankannya dan memberi
peringatan agar administrator dapat meninjaunya; skrip kustom tersebut juga
tidak ditimpa oleh backfill cache. Pengaturan tambahan dan kondisi nonaktif pada
preset existing tetap dipertahankan. Penambahan parameter tidak menghapus WAN,
WiFi, host LAN, parameter native modem atau bagian UI yang sudah ada.

Nilai VLAN `0 (untagged)` ditampilkan sesuai laporan modem. Perubahan ke VLAN
tagged bergantung pada dukungan firmware dan jalur VLAN OLT/router; penerimaan
task oleh ACS bukan bukti perubahan berhasil. Periksa hasil pembacaan balik
sebelum melakukan migrasi banyak perangkat. Pembaruan aplikasi tidak menjalankan
migrasi VLAN modem secara otomatis.

Jika ingin memaksa instalasi tanpa membuat ACS lokal, gunakan:

```bash
sudo INSTALL_GENIEACS=0 bash install.sh
```

Setelah itu isi URL NBI eksternal dari menu `GenieACS > Pengaturan`. Gunakan jaringan privat/VPN dan firewall; jangan membuka NBI `7557` langsung ke internet.

## Service

Systemd:

```bash
fakenet-billing-stack start
fakenet-billing-stack restart
fakenet-billing-stack stop
fakenet-billing-stack status
fakenet-billing-stack update
```

Service utama:

- `fakenet-billing.service`
- `fakenet-billing-isolir.service`
- `fakenet-billing-voucher.service`
- `fakenet-billing-wifiku.service`
- `fakenet-billing-radius-connector.service`
- `fakenet-billing-waha.service`

Service GenieACS bawaan berikut hanya ada dan ikut dikelola jika install dilakukan pada mesin kosong tanpa GenieACS existing:

- `fakenet-billing-genieacs-mongodb.service`
- `fakenet-billing-genieacs-cwmp.service`
- `fakenet-billing-genieacs-nbi.service`
- `fakenet-billing-genieacs-fs.service`
- `fakenet-billing-genieacs-ui.service`

Worker BullMQ Whatsapp berjalan di dalam `fakenet-billing.service`. Billing Setting tetap menentukan kapan invoice, reminder, isolir, aktivasi, dan notifikasi dibuat. Menu Whatsapp Gateway mengendalikan enable gateway dan template. Kecepatan kirim otomatis: pesan transaksi seperti pembayaran/voucher diprioritaskan cepat, sedangkan broadcast dan postpaid billing cycle dikirim bertahap dengan jeda aman. WAHA berfungsi sebagai pengirim, sedangkan BullMQ menyimpan jadwal dan retry di Redis dengan concurrency satu.

Jika gateway terputus, gunakan **Hubungkan Ulang** di panel Whatsapp Gateway.
Panel tetap menyediakan tombol tersebut ketika status belum selesai dimuat.
Pemulihan otomatis hanya memeriksa gateway lokal yang diaktifkan, memakai jeda
dan satu proses pemulihan bersama. Sesi, nomor tertaut dan antrean tidak dihapus.
Saat WhatsApp meminta penautan ulang, lakukan pemindaian QR dari panel.
Installer/updater menyiapkan penyesuaian halaman login pada versi engine yang
sudah diuji, tanpa mengganti image kustom yang sudah kompatibel. Jika versi
engine belum dikenal, persiapan berhenti dengan pesan yang jelas; jangan hapus
folder sesi sebagai langkah pemulihan.

**Gateway nonaktif (bawaan instalasi baru):** pesan tidak dibuat, baik sebagai
draft maupun antrean. Pembayaran dan penerbitan invoice tetap diproses.
Mengaktifkan gateway tidak mengirim ulang draft lama atau mengejar jadwal
notifikasi yang sudah lewat. Menonaktifkan gateway membatalkan pesan yang
masih antre tanpa menghapus riwayatnya.

Aktivasi pertama: centang **Enable gateway**, pilih **Tautkan WhatsApp**,
scan QR bila diperlukan, lalu klik **Simpan** setelah terhubung. Mencentang
saja belum mengaktifkan pengiriman. Izin penautan dibatasi pada sesi login
dan kedaluwarsa setelah sepuluh menit. Jika dibatalkan atau sesi berakhir,
tautkan kembali dari menu yang sama.

Untuk gateway aktif yang terputus, gunakan **Hubungkan Ulang** tanpa
menonaktifkan Enable. Pemulihan mengecek sesi dan ketersediaan gambar QR,
lalu memulihkan layanan WhatsApp lokal bila macet. Tidak perlu restart VM,
logout, atau menghapus sesi. Percobaan dibatasi dan memiliki jeda; kegagalan
ditampilkan pada panel. Setelah tersambung, pesan dilanjutkan sesuai jeda
pengiriman tanpa perlu Simpan lagi. Tombol **Tersimpan** terkunci jika tidak
ada perubahan; permintaan simpan identik juga dilewati di backend.

**Gateway aktif, tetapi WhatsApp belum tertaut:** pesan menunggu koneksi
tanpa menghabiskan jatah percobaan kirim. OTP tetap dibatasi masa berlaku.
Broadcast dikirim bertahap dengan jeda setelah 100 pengiriman. Pembayaran
dan OTP tetap diprioritaskan.

BullMQ membantu menjaga urutan, retry, dan laju pengiriman. BullMQ maupun WAHA tidak menjamin akun WhatsApp bebas pembatasan; gunakan nomor yang memiliki persetujuan penerima, hindari pesan berulang, dan pertahankan jeda serta jam kirim yang wajar.

## Verifikasi Login Opsional

Default repository dan instalasi baru memakai kode verifikasi lokal, bukan Cloudflare Turnstile. Pengaktifan Turnstile dilakukan oleh pengembang melalui file konfigurasi backend, tidak melalui menu web. Pengaturan aktif/nonaktif verifikasi login yang sudah ada tetap berlaku.

Untuk menggunakan Turnstile:

1. Buat widget Turnstile mode **Managed** di akun Cloudflare, lalu daftarkan hostname yang digunakan untuk login billing.
2. Siapkan file konfigurasi privat:

```bash
sudo install -m 600 /opt/fakenet-billing/deploy/fakenet-billing-turnstile.env.example /etc/fakenet-billing-turnstile.env
sudo nano /etc/fakenet-billing-turnstile.env
```

3. Isi konfigurasi berikut dengan key milik instalasi sendiri:

```ini
LOGIN_TURNSTILE_ENABLED=1
LOGIN_TURNSTILE_DOMAINS=billing.example.net
LOGIN_TURNSTILE_SITE_KEY=ISI_SITE_KEY
LOGIN_TURNSTILE_SECRET_KEY=ISI_SECRET_KEY
```

4. Muat ulang service utama:

```bash
sudo chmod 600 /etc/fakenet-billing-turnstile.env
sudo systemctl restart fakenet-billing
```

- `LOGIN_TURNSTILE_ENABLED=0`, file tidak ada, atau flag belum diisi: tetap menggunakan kode verifikasi biasa.
- Hostname yang cocok dengan konfigurasi beserta subdomainnya menggunakan Turnstile. Isi hostname tanpa `https://`, port, atau path. Hostname dapat dipisahkan dengan koma.
- Akses melalui IP lokal tetap memakai kode verifikasi biasa dan tidak memuat script Cloudflare. Domain di luar daftar juga mempertahankan verifikasi biasa.
- Jika satu VM melayani beberapa domain dengan widget/key berbeda, tambahkan profil per domain pada file privat yang sama, misalnya:

```ini
LOGIN_TURNSTILE_ADDITIONAL_SITES='[{"domains":["billing.example.org"],"siteKey":"ISI_SITE_KEY_LAIN","secretKey":"ISI_SECRET_KEY_LAIN"}]'
```

- Token wajib diverifikasi server dan harus cocok dengan hostname serta aksi login. Token kedaluwarsa atau sudah dipakai ditolak; gangguan Cloudflare tidak otomatis mematikan proteksi pada domain tersebut.
- Turnstile hanya melindungi login billing, tidak diterapkan pada webhook pembayaran, invoice publik, atau OTP WifiKu. Rate limit login tetap aktif.
- Secret Key hanya disimpan di backend. Jangan memasukkan file privat atau key asli ke Git. Updater mempertahankan file konfigurasi ini dan menyertakannya dalam backup privat pre-update; uninstall total menghapusnya.

## Update Aman

Update dari web:

1. Login sebagai admin.
2. Buka `Pengaturan`.
3. Klik `Update Aplikasi`.

Update dari terminal:

```bash
sudo fakenet-billing-stack update
```

Updater akan:

1. Membuat backup pre-update ke `/var/backups/fakenet-billing`.
2. Backup mencakup `data/`, env aplikasi/WAHA/GenieACS, metadata source, dump PostgreSQL aplikasi dan Radius, serta snapshot definisi dan nilai Virtual Parameters, preset, provision, dan UI config GenieACS.
3. Mengambil source terbaru via Git jika folder punya `.git`.
4. Atau memakai `FAKENET_UPDATE_ARCHIVE_URL` jika install dari archive.
5. Memasang dependency di staging directory dengan timeout, lalu mengaktifkannya secara atomik hanya setelah verifikasi berhasil.
6. Memverifikasi modul BullMQ dan Web Push sebelum service direstart.
7. Restart service aplikasi tanpa me-restart Redis, PostgreSQL, Docker, atau FreeRADIUS.
8. Menjalankan repair ringan untuk menyelaraskan helper command, systemd unit, dan konfigurasi FreeRADIUS tanpa menghapus data.
9. Memvalidasi payload repository lengkap, termasuk helper update, SQL FreeRADIUS, service systemd, bootstrap GenieACS, dan seluruh file Virtual Parameters.
10. Menyinkronkan Virtual Parameters GenieACS melalui NBI localhost pada ACS bawaan maupun GenieACS existing, lalu memverifikasi parameter billing lengkap tanpa mengubah parameter existing lainnya.
11. Menghentikan update sebelum restart jika repair atau sinkronisasi GenieACS gagal, sehingga kegagalan tidak dilaporkan sebagai update sukses.
12. Memastikan health check aplikasi dan worker BullMQ berhasil sebelum update dinyatakan selesai.

Updater memakai aksi internal `restart-app`, sehingga Redis, PostgreSQL, Docker, dan FreeRADIUS tidak direstart saat pembaruan source. Perintah `restart` tetap tersedia untuk restart penuh ketika memang diperlukan oleh administrator.

Timeout instal dependency default adalah 600 detik dan dapat diubah lewat `FAKENET_NPM_INSTALL_TIMEOUT_SECONDS`. Timeout download source archive default adalah 900 detik dengan retry, dan dapat diubah lewat `FAKENET_UPDATE_DOWNLOAD_TIMEOUT_SECONDS` serta `FAKENET_UPDATE_DOWNLOAD_RETRIES`. Jika instalasi gagal atau timeout, dependency aktif tetap dipertahankan, service tidak direstart memakai dependency setengah terpasang, dan lock update dilepas otomatis.

Data aplikasi di `data/` tidak dihapus oleh updater. Untuk install PostgreSQL, file backup berisi:

- `db/fakenet_billing.dump`
- `db/radius.dump`
- `etc/fakenet-billing.env`
- `etc/fakenet-billing-waha.env`
- `etc/fakenet-billing-genieacs.env`
- `manifest.txt`

Log update:

```bash
/var/log/fakenet-billing/update.log
```

### Jika Update Dari Web Tidak Berjalan

Pada versi lama, halaman `Pengaturan > Update Aplikasi` bisa masih menampilkan format seperti:

```text
Update tersedia
Klik Update Aplikasi untuk mengambil versi terbaru tanpa menghapus data.
Terpasang: 374268b | GitHub: ef02779 | Branch: main
```

Tombol update web tetap bisa dipakai selama proses updater tidak terkunci. Jika setelah klik update versi tidak berubah, jalankan perbaikan sekali dari terminal server:

```bash
sudo fakenet-billing-stack clear-update-lock
sudo fakenet-billing-stack update
```

Setelah server berhasil naik ke versi baru, updater sudah otomatis membersihkan lock basi dan update berikutnya bisa dilakukan dari web.

Khusus instalasi `v1.1.2` atau lebih lama yang belum memiliki perbaikan updater, lakukan bootstrap satu kali dari terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/fakehotspot12/FAKE.NET-BILLING/main/bootstrap-update.sh | sudo bash
```

Bootstrap memvalidasi lock, menghapus lock stale, lalu mengambil updater terkini tanpa memakai helper lama. Mulai `v1.2.1`, update dari web berjalan pada transient systemd unit sehingga tetap hidup ketika service aplikasi direstart dan lock dibersihkan saat proses selesai.

#### Clean Lock Update

Gunakan ini jika halaman update menampilkan update tersedia, tetapi versi tidak berubah setelah tombol `Update Aplikasi` dipencet, atau log berisi `Update lain masih berjalan`.

```bash
sudo fakenet-billing-stack clear-update-lock
sudo fakenet-billing-stack update
```

Perintah pertama hanya menghapus lock stale dan akan menolak bila updater masih benar-benar aktif. Perintah kedua menjalankan update normal, tetap membuat backup pre-update, lalu restart service aplikasi.

Untuk audit cepat:

```bash
cd /opt/fakenet-billing
git rev-parse --short HEAD
node -p "require('./package.json').version"
sudo systemctl status fakenet-billing --no-pager
sudo tail -100 /var/log/fakenet-billing/update.log
```

Jika `fakenet-billing-stack update` masih gagal, cek poin berikut:

- Server harus bisa akses repository Git yang digunakan saat install.
- Folder `/opt/fakenet-billing` harus berupa Git checkout jika update memakai Git.
- Jangan edit file source tracked langsung di server client. Data aplikasi tetap aman karena berada di `data/` atau database dan tidak ikut ditimpa updater.
- Jika ada perubahan tracked lokal, updater akan mencoba menyimpannya ke Git stash sebelum `pull`.

## Uninstall Total

Gunakan uninstall total jika ingin menghapus aplikasi dari mesin yang sama, misalnya sebelum install ulang dari awal. Perintah ini menghapus service aplikasi, source di `/opt/fakenet-billing`, wrapper `uninstall.sh` yang ikut terpasang di folder aplikasi, env, database aplikasi, database Radius, data GenieACS lokal, session WAHA, log, backup, dan command helper `fakenet-billing-stack`/`fakenet-billing-update`.

```bash
cd /root/FAKE.NET-BILLING
sudo bash install.sh uninstall
```

Untuk proses non-interaktif:

```bash
sudo FAKENET_UNINSTALL_CONFIRM=YES bash install.sh uninstall
```

Atau:

```bash
sudo bash install.sh uninstall --yes
```

Wrapper khusus dengan hasil yang sama juga tersedia:

```bash
sudo bash /opt/fakenet-billing/uninstall.sh
sudo bash /opt/fakenet-billing/uninstall.sh --yes
```

Jika mesin tersebut memang khusus untuk FAKE.NET Billing dan ingin ikut mencabut paket OS pendukung yang dipasang installer, gunakan mode purge dependency:

```bash
sudo bash install.sh uninstall --purge-deps
```

Atau non-interaktif:

```bash
sudo FAKENET_UNINSTALL_CONFIRM=YES bash install.sh uninstall --purge-deps
```

Yang dihapus:

- `/opt/fakenet-billing`
- `/opt/fakenet-billing-waha`
- `/opt/fakenet-billing-genieacs`
- `/etc/fakenet-billing.env`
- `/etc/fakenet-billing-waha.env`
- `/etc/fakenet-billing-genieacs.env`
- `/var/log/fakenet-billing`
- `/var/backups/fakenet-billing`
- Database PostgreSQL `fakenet_billing` dan `radius`
- Role PostgreSQL aplikasi dan Radius
- Service `fakenet-billing*`
- Helper `/usr/local/bin/fakenet-billing-stack`, `/usr/local/bin/fakenet-billing-update`, dan `/usr/local/bin/fakenet-billing-uninstall` jika ada
- Seluruh key antrean Redis dengan prefix khusus `fakenet-billing:bullmq`; key Redis aplikasi lain tidak disentuh

Paket OS seperti PostgreSQL, Redis, FreeRADIUS, SNMP tools, Docker, Node.js, Git, dan curl tidak dihapus pada uninstall normal karena bisa dipakai aplikasi lain. Paket pendukung seperti PostgreSQL, Redis, FreeRADIUS, Docker, Node.js/npm, SNMP tools, dan Tesseract baru dicabut jika memakai `--purge-deps`.

## Backup dan Restore

Dari aplikasi:

- `Pengaturan` -> `Download Backup`
- `Pengaturan` -> `Restore Backup`

Backup memuat data penting aplikasi seperti user, member, Radius, invoice, transaksi, inventaris, aset, WA Gateway, payment gateway, dan konfigurasi.

## Catatan Payment Gateway

Halaman login memuat informasi publik yang dibutuhkan untuk review payment gateway:

- Produk layanan yang dijual.
- Ringkasan syarat dan ketentuan.
- Kontak customer service sesuai data usaha.

Untuk Tripay, callback/webhook default:

```text
https://billing-domain.example.net/api/payment-gateway/webhook
```

Satu webhook dipakai untuk pembayaran voucher dan paket bulanan. Voucher dikunci ke QRIS, paket bulanan mengikuti channel yang diaktifkan di provider.

## GitHub Release

Sebelum upload ke GitHub:

- Pastikan `data/store.json` tidak ikut commit.
- Pastikan `/etc/*.env` tidak ikut commit.
- Pastikan private key dan kredensial produksi tidak ada di repository.
- Gunakan `.env.example` dan file `deploy/*.env` sebagai template saja.

Default user untuk install baru dibuat otomatis jika data masih kosong:

```text
username: admin
password: password acak dari output installer
```

Segera ubah password setelah login pertama.
# Pengaturan OLT dan ONU

Pada monitoring OLT, **Kelola OLT** memisahkan Koneksi OLT, Profil Perangkat,
Profil Otomasi, dan Otomasi ACS. Registrasi ONU dan ceklis Registrasi Otomatis
per PON tetap tersedia. Profil otomasi menyimpan paket VLAN, bandwidth, dan
tipe ONU dari preset PON untuk digunakan kembali. Untuk mengganti profil PON
yang aktif otomatis, nonaktifkan registrasi PON dahulu, periksa preset baru,
lalu aktifkan kembali. Konfigurasi pelanggan existing tidak diganti massal.

**Pengaturan ONU** pada ZTE menyatukan Layanan, LAN/WiFi, IP Host, WAN, dan
ACS/TR069. Layanan memakai satu editor T-CONT → GEM → VLAN dengan pemeriksaan
dependensi. IP Host menampilkan indeks dan kapasitas native, IP, mask,
gateway, DNS, dan penanda ACS. Billing mengelola maksimal dua IP Host dengan mode DHCP, Static dan PPPoE. Host
existing di luar batas tetap dapat dilihat. Password PPPoE tersimpan
tetap dipertahankan jika kolom password dikosongkan. Editor binding WAN
route/bridge terpisah belum tersedia.
IP Host yang masih terkait TR069 dilindungi dari penghapusan umum.
VLAN100 existing dipakai ulang jika jalurnya sesuai. Otomasi tidak mengambil
Host3 atau mengubah host PPPoE menjadi DHCP; konflik ditahan untuk diperiksa.

Pengaturan manajemen memisahkan dua pilihan: **VLAN 100 + IP Host DHCP** dan
**TR-069 / ACS**. Pilihan pertama menyiapkan jalur manajemen tanpa mengaktifkan
TR-069. Pilihan kedua tanpa jalur VLAN100 hanya memakai layanan TR-069 existing
yang identitas serta pemetaan native-nya terverifikasi. Layanan gabungan
INTERNET_TR069_VOIP tidak dipecah, dipindah, atau dibuat ulang otomatis. Jalur
yang tidak terbaca ditahan untuk pemeriksaan, bukan ditebak dari nama layanan.
Keduanya dapat diaktifkan bersama untuk ONU baru; pengaturan lama tetap terbaca
dengan perilaku sebelumnya sampai pilihan disimpan ulang. Pada ONU existing,
Siapkan VLAN 100 dan Enable/Disable TR069 adalah tindakan terpisah yang memakai
pratinjau dan konfirmasi. Disable mempertahankan jalur layanan dan IP Host.
Pengecualian ACS per SN tersimpan terpisah dari
layanan manual. Semua perubahan native memerlukan pratinjau, konfirmasi,
pemeriksaan identitas/konfigurasi sebelum kirim dan pembacaan ulang hasil.
Hasil yang belum pasti tidak dikirim ulang otomatis. Dukungan native dibatasi
pada firmware dan topologi yang telah diverifikasi oleh driver.
