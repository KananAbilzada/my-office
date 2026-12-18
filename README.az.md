# 🏢 My Office

AI agentləriniz üçün 3D ofis: **Claude**, **ChatGPT** və **Gemini**, hər biri öz rəsmi mühərriki və sizin öz hesabınızla. Hər layihəniz bir otaqdır, hər agent masa arxasında oturan bir işçidir. Tapşırığı Rəhbərə verirsiniz, o düzgün işçini seçir, həmin işçi işə başlayır. İşçilərin necə işlədiyini görür, suallarına cavab verir, işi dayandırır və ya geri qaytarırsınız.

- **Rəhbər** — bütün ofis üçün bir nəfər: tapşırığı oxuyub düzgün işçiyə verir.
- **İşçilər** — AI agentləri; hər birinin öz qovluğu, qaydaları, qadağaları və istəsəniz öz AI-ı var.
- **🕸 Xəritə** — kim kimə tabedir, kimin hansı qaydası, qadağası və access-i var (canlı); elə oradan dəyişmək də olur.
- **Agent Activity** — işçilər layihələrə görə qruplaşıb: işləyən layihə və işçilər yuxarıda, hər qrup bir kliklə yığılır.

![İlk açılışda ofis: demo dizaynda Demo Studio komandası](docs/screenshots/office.jpg)

| 🕸 Xəritə | ✏️ Xəritədə qayda və qadağa redaktəsi |
|---|---|
| ![Xəritə](docs/screenshots/map.jpg) | ![Redaktə](docs/screenshots/map-edit.jpg) |

🎬 **1 dəqiqəlik video:** [videoya baxın](docs/video/my-office-promo.mp4) (telefon üçün şaquli: [burada](docs/video/my-office-promo-vertical.mp4)). Musiqi: "Christmas Spirit", Shane Ivers (redaktə olunub), https://www.silvermansound.com, CC BY 4.0.

## Tez başlamaq (kod bilmək lazım deyil)

Lazımdır:
1. **Node.js** (LTS) — https://nodejs.org
2. **Claude Code**, Claude hesabınızla daxil olunmuş — https://claude.com/claude-code (bir dəfə `claude` yazıb daxil olun). Claude hesabınız yoxdur? Quraşdırma əvəzinə ChatGPT-ni qoşa bilər: [AI seçmək](#ai-seçmək).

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
| Öz layihəmi (otaq) əlavə edim | 🕸 Xəritə → **＋ Layihə**: yeni boş qovluq və ya kompüterdəki mövcud qovluq (**Seç…**). Və ya `npm run office` → **Add a project**. Binada üç komanda otağı var: artıq layihələr xəritədə və söhbətlərdə olur, 3D-də yox |
| Agent əlavə edim | `npm run office` → **Add an agent** (şablon: frontend, backend, iOS, Android, marketinq, lead…) — və ya 🕸 Xəritədə layihəni seçin → ✏️ Redaktə |
| Agentin qaydasını, qadağasını dəyişim | 🕸 Xəritə → işçiyə klik → ✏️ Redaktə, və ya `npm run office` |
| Ofisin, Rəhbərin adını dəyişim | 🕸 Xəritə → öz kartınıza (ən yuxarı) klik → ✏️ Redaktə |
| Rəhbərin öz qaydalarını dəyişim | 🕸 Xəritə → Rəhbərə klik → ✏️ Redaktə (və ya `office/rehber.md`) |
| Rəhbərin işi necə payladığını dəyişim | 🕸 Xəritə → layihəyə klik → ✏️ Redaktə (və ya `office/rehber.md`) |
| Öz 3D dizaynımı qoyum | [docs/DESIGN.md](docs/DESIGN.md) |
| Arxa planda işləsin (Mac) | `npm run service:install` |

Sizin `office.json`, layihələriniz (demodan başqa) və dizayn paketləriniz git-ə **düşmür**: yeniləmə çəkəndə kompüterinizdə qalır.

## AI seçmək

Hər işçi başqa AI ilə işləyə bilər, hamısı eyni vaxtda. Hər AI-ı şirkətin öz rəsmi mühərriki və sizin öz hesabınız işlədir, Claude-un Claude Code ilə işlədiyi kimi: bir dəfə daxil olursunuz, söhbət eyni qalır.

| AI | Mühərrik | Giriş | Xərc |
|---|---|---|---|
| Claude | Claude Code (Claude Agent SDK) | Claude hesabınız | Claude planınız |
| ChatGPT | OpenAI-ın [Codex App Server](https://developers.openai.com/codex/app-server)-i | brauzerdə "Sign in with ChatGPT" | ChatGPT planınız |
| Gemini | Google-un [Antigravity CLI](https://antigravity.google/docs/cli/acp/)-ı (`agy acp`) | brauzerdə "Continue with Google" | Google AI planınız (Free, Pro, Ultra) |

Öz AI-ı seçilməyən işçi ofisin standart AI-ı ilə işləyir (quraşdırmada seçilir).

- **Bir işçi:** 🕸 Xəritə → işçiyə klikləyin → panelin yuxarısında **AI** (Rəhbər üçün də). Və ya işçinin faylında `model:` (Rəhbər: `office.json`-da `"agentModels": { "main": ... }`): `claude-opus-5-5`, `chatgpt/gpt-6.3-astra`, `gemini/gemini-4-neon`, ya da ofisin standartı üçün `inherit`.
- **Bütün ofis:** 🕸 Xəritə → ofis → Redaktə → standart AI. Və ya `office.json`-da `"model"`.
- **Bir söhbət:** söhbətin yuxarısındakı model siyahısı. Başqa AI-a keçid yeni sessiya açır, əvvəlki söhbət ona mətn kimi verilir.

ChatGPT-ni qoşmaq üçün söhbətin model siyahısının və ya 🕸 Xəritədəki istənilən AI siyahısının sonunda **＋ AI qoş…** seçin: AI hesabları pəncərəsi açılır (aşağıdakı **AI hesabları** ilə eynidir). OpenAI-ın Codex-i (`@openai/codex`, təxminən 370 MB) `.runtime/codex`-ə yüklənir və brauzerdə ChatGPT giriş səhifəsi açılır.

Gemini-ni də eyni yolla qoşursunuz: **＋ Gemini qoş…**. Google-un Antigravity CLI-ı (`agy`, təxminən 110 MB, Google-un SHA-512-si ilə yoxlanılır) `.runtime/gemini`-yə yüklənir və Google giriş səhifəsi açılır. Google dəyişdirilməmiş `agy`-ni ACP ilə başqa proqramdan işlətməyə icazə verir ([FAQ](https://antigravity.google/docs/faq/)). Girişi `agy` özü saxlayır (Keychain, `~/.gemini`): bu kompüterdə `agy` işlədən başqa proqramlar da eyni hesabı görür.

ChatGPT və Gemini-dən əvvəl bilin:

- Əvvəlki mesaja qayıdanda söhbət geri qayıdır, fayllar yox.
- Bu işçilər köməkçi agent açmır və layihənin `CLAUDE.md`-sini oxumur (Codex `AGENTS.md` oxuyur).
- ChatGPT, "default" rejim: sərbəst oxuyur, fayl yazmazdan, yazan əmr işlətməzdən və internetə çıxmazdan əvvəl soruşur. Gemini, "default" rejim: hər əmrdən və fayl dəyişikliyindən əvvəl soruşur. "Accept edits" və "auto" layihə qovluğunda yazmağa icazə verir.
- Gemini cavab yazarkən göndərdiyiniz mesaj cavab bitəndən sonra gedir (ChatGPT onu dərhal oxuyur).
- OpenAI və Google bu girişlərə öz istifadəniz üçün icazə verir, başqalarına təklif etdiyiniz xidmət və ya ortaq hesab üçün yox.

### AI hesabları

🕸 Xəritə → **Siz** → redaktə → **AI hesabları**: ofisdə hər AI hansı hesabla işləyir, yanında giriş və ya hesabı dəyişmək düyməsi. Claude-a giriş Terminal-da, ChatGPT və Gemini-yə brauzerdə olur: parolu və kodları özünüz yazırsınız.

Ofisin girişi Claude app-dən və Chrome extension-dan ayrıdır. Claude in Chrome və claude.ai konnektorları Claude hesabına bağlıdır, ona görə extension ofislə eyni hesabla daxil olmalıdır. Hesab dəyişəndə ofis bunu söhbətdə sizə və işçiyə deyir: işçi "giriş yoxdur" əvəzinə səbəbi göstərir. Yoxlama yerli faylı oxuyur, token getmir.

## Yeniləmək

```bash
npm run update
```

Yeni versiyanı çəkir, yalnız dəyişən hissəni qurur və yenidən başlatmağı deyir. Sizin ofisiniz (`office.json`, `office/`, `projects/`, `workspace/`, öz dizaynlarınız, `.runtime/`) git-də **yoxdur**: update onu heç vaxt üzərinə yazmır və toqquşma (conflict) olmur. Hər kəsin ofisi tam fərqli ola bilər: başqa otaqlar, agentlər, qaydalar. İlk açılışda bu fayllar `defaults/`-dan köçürülür, sonra sizindir.

Yalnız mühərrik (engine) fayllarını əl ilə dəyişmisinizsə, update dayanır və onları göstərir (heç nə dəyişmir). Onları PR kimi göndərin və ya `git stash` edin.

## Töhfə

Fikir, xəta, yenilik: [issue](../../issues) və ya pull request açın. Bax: [CONTRIBUTING.md](CONTRIBUTING.md).

Lisenziya: MIT. 3D ofis səhifəsi və dizayn skriptləri [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT) əsasında qurulub; ətraflı: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Pullu 3D modellər repoya daxil deyil.
