# 🏢 My Office

**Claude Code** agentləriniz üçün 3D ofis. Hər layihəniz bir otaqdır, hər agent masa arxasında oturan bir işçidir. Tapşırığı Rəhbərə verirsiniz, o düzgün işçini seçir, həmin işçi işə başlayır. İşçilərin necə işlədiyini görür, suallarına cavab verir, işi dayandırır və ya geri qaytarırsınız.

- **Rəhbər** — bütün ofis üçün bir nəfər: tapşırığı oxuyub düzgün işçiyə verir.
- **İşçilər** — Claude Code agentləri; hər birinin öz qovluğu, qaydaları və qadağaları var.
- **🕸 Xəritə** — kim kimə tabedir, kimin hansı qaydası, qadağası və access-i var (canlı); elə oradan dəyişmək də olur.
- **Agent Activity** — işçilər layihələrə görə qruplaşıb: işləyən layihə və işçilər yuxarıda, hər qrup bir kliklə yığılır.

![İlk açılışda ofis: demo dizaynda Demo Studio komandası](docs/screenshots/office.jpg)

| 🕸 Xəritə | ✏️ Xəritədə qayda və qadağa redaktəsi |
|---|---|
| ![Xəritə](docs/screenshots/map.jpg) | ![Redaktə](docs/screenshots/map-edit.jpg) |

## Tez başlamaq (kod bilmək lazım deyil)

Lazımdır:
1. **Node.js** (LTS) — https://nodejs.org
2. **Claude Code**, Claude hesabınızla daxil olunmuş — https://claude.com/claude-code (bir dəfə `claude` yazıb daxil olun)

Sonra:

- **Mac:** qovluğu yükləyin və ya clone edin, **`Start.command`** faylına iki dəfə klikləyin. Hər şeyi özü qurur, adınızı soruşur və ofisi açır.
- **İstənilən kompüter, terminalda:**
  ```bash
  npm run setup
  npm start
  ```
  Sonra yazdığı ünvanı açın (adətən http://127.0.0.1:4800).

Ofis **Demo Studio** komandası ilə açılır (lead Max, frontend Ada, backend Leo), `workspace/demo-app/` üzərində işləyirlər. Rəhbərə klikləyib yazın: *"Demo veb səhifəyə qaranlıq rejim düyməsi əlavə et"*.

## Özünüzə uyğunlaşdırmaq

Hər şey adi fayllardır, koda toxunmaq lazım deyil.

| İstəyirəm… | Belə edin |
|---|---|
| Öz layihəmi (otaq) əlavə edim | `npm run office` → **Add a project**, layihə qovluğunu terminala sürüşdürün |
| Agent əlavə edim | `npm run office` → **Add an agent** (şablon: frontend, backend, iOS, Android, marketinq, lead…) — və ya 🕸 Xəritədə layihəni seçin → ✏️ Redaktə |
| Agentin qaydasını, qadağasını dəyişim | 🕸 Xəritə → işçiyə klik → ✏️ Redaktə, və ya `npm run office` |
| Ofisin, Rəhbərin adını dəyişim | 🕸 Xəritə → öz kartınıza (ən yuxarı) klik → ✏️ Redaktə |
| Rəhbərin öz qaydalarını dəyişim | 🕸 Xəritə → Rəhbərə klik → ✏️ Redaktə (və ya `office/rehber.md`) |
| Rəhbərin işi necə payladığını dəyişim | 🕸 Xəritə → layihəyə klik → ✏️ Redaktə (və ya `office/rehber.md`) |
| Öz 3D dizaynımı qoyum | [docs/DESIGN.md](docs/DESIGN.md) |
| Arxa planda işləsin (Mac) | `npm run service:install` |

Sizin `office.json`, layihələriniz (demodan başqa) və dizayn paketləriniz git-ə **düşmür**: yeniləmə çəkəndə kompüterinizdə qalır.

## Yeniləmək

```bash
npm run update
```

Yeni versiyanı çəkir, yalnız dəyişən hissəni qurur və yenidən başlatmağı deyir. Sizin ofisiniz (`office.json`, `office/`, `projects/`, `workspace/`, öz dizaynlarınız, `.runtime/`) git-də **yoxdur**: update onu heç vaxt üzərinə yazmır və toqquşma (conflict) olmur. Hər kəsin ofisi tam fərqli ola bilər: başqa otaqlar, agentlər, qaydalar. İlk açılışda bu fayllar `defaults/`-dan köçürülür, sonra sizindir.

Yalnız mühərrik (engine) fayllarını əl ilə dəyişmisinizsə, update dayanır və onları göstərir (heç nə dəyişmir). Onları PR kimi göndərin və ya `git stash` edin.

## Töhfə

Fikir, xəta, yenilik: [issue](../../issues) və ya pull request açın. Bax: [CONTRIBUTING.md](CONTRIBUTING.md).

Lisenziya: MIT. 3D ofis səhifəsi və dizayn skriptləri [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT) əsasında qurulub; ətraflı: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Pullu 3D modellər repoya daxil deyil.
