# 🏢 My Office

AI agentləriniz üçün 3D ofis: standart olaraq **Claude Code**, istəsəniz **OpenCode** vasitəsilə pulsuz modellər. Hər layihəniz bir otaqdır, hər agent masa arxasında oturan bir işçidir. Tapşırığı Rəhbərə verirsiniz, o düzgün işçini seçir, həmin işçi işə başlayır. İşçilərin necə işlədiyini görür, suallarına cavab verir, işi dayandırır və ya geri qaytarırsınız.

- **Rəhbər** — bütün ofis üçün bir nəfər: tapşırığı oxuyub düzgün işçiyə verir.
- **İşçilər** — AI agentləri; hər birinin öz qovluğu, qaydaları, qadağaları və istəsəniz öz AI-ı var.
- **🕸 Xəritə** — kim kimə tabedir, kimin hansı qaydası, qadağası və access-i var (canlı); elə oradan dəyişmək də olur.

![İlk açılışda ofis: demo dizaynda Demo Studio komandası](docs/screenshots/office.jpg)

| 🕸 Xəritə | ✏️ Xəritədə qayda və qadağa redaktəsi |
|---|---|
| ![Xəritə](docs/screenshots/map.jpg) | ![Redaktə](docs/screenshots/map-edit.jpg) |

## Tez başlamaq (kod bilmək lazım deyil)

Lazımdır:
1. **Node.js** (LTS) — https://nodejs.org
2. **Claude Code**, Claude hesabınızla daxil olunmuş — https://claude.com/claude-code (bir dəfə `claude` yazıb daxil olun). Claude hesabınız yoxdur? Quraşdırma əvəzinə pulsuz modelləri qoşa bilər: [AI seçmək](#ai-seçmək).

Sonra:

- **Mac:** qovluğu yükləyin və ya clone edin, **`Start.command`** faylına iki dəfə klikləyin. Hər şeyi özü qurur, adınızı soruşur və ofisi açır.
- **İstənilən kompüter, terminalda:**
  ```bash
  npm run setup
  npm start
  ```
  Sonra yazdığı ünvanı açın (adətən http://127.0.0.1:4800).

Ofis **Demo Studio** komandası ilə açılır (lead Max, frontend Ada, backend Leo), `workspace/demo-app/` üzərində işləyirlər. Rəhbərə klikləyib yazın: *"Demo veb səhifəyə qaranlıq rejim düyməsi əlavə et"*. (Pulsuz modellərdə Ada-ya klikləyib ona yazın: Rəhbərə Claude lazımdır.)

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

## AI seçmək

Hər işçi başqa AI ilə işləyə bilər, hamısı eyni vaxtda. Öz AI-ı seçilməyən işçi ofisin standart AI-ı ilə işləyir. Onu quraşdırma təyin edir: Claude varsa Claude, yoxdursa pulsuz modellər.

- **Bir işçi:** 🕸 Xəritə → işçi → Redaktə → **AI**. Və ya işçinin faylında `model:`: `claude-opus-5-5`, `opencode/deepseek-v4.1-flash-free`, ofisin standartı üçün `inherit`.
- **Bütün ofis:** 🕸 Xəritə → ofis → Redaktə → Standart AI. Və ya `office.json`-da `"model"`.
- **Bir söhbət:** söhbətin yuxarısındakı model siyahısı. Claude ilə başqa AI arasında keçəndə yeni sessiya başlayır və indiyə qədərki söhbəti mətn kimi alır.

Pulsuz modelləri sonra qoşmaq üçün söhbətin model siyahısında **＋ Pulsuz AI qoş…** seçin. [OpenCode](https://opencode.ai) (təxminən 240 MB) `.runtime/opencode` qovluğuna yüklənir. Hesab və açar lazım deyil.

### AI hesabları

🕸 Xəritə → **Siz** → redaktə → **AI hesabları**: ofisdə hər AI hansı hesabla işləyir, yanında giriş və ya hesabı dəyişmək düyməsi. Giriş Terminal-da olur: parolu və kodları özünüz yazırsınız. OpenCode qoşulandan sonra eyni yerdən ChatGPT, Gemini və başqalarına öz abunəliyiniz və ya açarınızla daxil olursunuz.

Ofisin girişi Claude app-dən və Chrome extension-dan ayrıdır. Claude in Chrome və claude.ai konnektorları Claude hesabına bağlıdır, ona görə extension ofislə eyni hesabla daxil olmalıdır. Hesab dəyişəndə ofis bunu söhbətdə sizə və işçiyə deyir: işçi "giriş yoxdur" əvəzinə səbəbi göstərir. Yoxlama yerli faylı oxuyur, token getmir.

Pulsuz modellərdən əvvəl bilin:

- **Onlara məxfi kod və məlumat verməyin.** Bəziləri göndərdiyinizi saxlayır və öyrənmə üçün istifadə edir: [OpenCode-un siyahısı](https://opencode.ai/docs/zen).
- İstifadə limiti var və modellərin siyahısı dəyişir. Model dolu və ya əlçatmaz olanda söhbət bunu yazır: başqasını seçin.
- Rəhbər onlarla işləmir. Rəhbərə Claude seçin və ya tapşırığı birbaşa işçiyə yazın.
- Əvvəlki mesaja qayıdanda fayllar yalnız layihə git qovluğudursa geri qaytarılır.
- Bu işçilər alt-agent açmır, layihənin `CLAUDE.md` faylını oxumur və "avto" rejimi "dəyişiklikləri qəbul et" kimi işləyir.

## Yeniləmək

```bash
npm run update
```

Yeni versiyanı çəkir, yalnız dəyişən hissəni qurur və yenidən başlatmağı deyir. Sizin ofisiniz (`office.json`, `office/`, `projects/`, `workspace/`, öz dizaynlarınız, `.runtime/`) git-də **yoxdur**: update onu heç vaxt üzərinə yazmır və toqquşma (conflict) olmur. Hər kəsin ofisi tam fərqli ola bilər: başqa otaqlar, agentlər, qaydalar. İlk açılışda bu fayllar `defaults/`-dan köçürülür, sonra sizindir.

Yalnız mühərrik (engine) fayllarını əl ilə dəyişmisinizsə, update dayanır və onları göstərir (heç nə dəyişmir). Onları PR kimi göndərin və ya `git stash` edin.

## Töhfə

Fikir, xəta, yenilik: [issue](../../issues) və ya pull request açın. Bax: [CONTRIBUTING.md](CONTRIBUTING.md).

Lisenziya: MIT. 3D ofis səhifəsi və dizayn skriptləri [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT) əsasında qurulub; ətraflı: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Pullu 3D modellər repoya daxil deyil.
