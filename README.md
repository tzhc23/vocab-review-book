# 词笺 · 期末单词复习册

一个可以直接运行、也可以部署到公网的个人英语复习网站。每天批量录入单词，按日期自动归入同一词库；自动联网补全音标、英/美发音、英文释义、双语例句和常见词形；按遗忘曲线安排复习；每天还可以写一篇英语议论文，按大学英语四级（CET-4）写作标准评分并生成纠错稿与润色稿。

## 功能清单

- **每日收词**：每行一个单词或短语，也支持逗号、分号分隔；同一天的内容自动按录入日期汇总。支持 `take care of` 这类短语。
- **本地 SQLite + Supabase 云同步**：本地使用 SQLite 保证查询速度；配置 Supabase 后，每次修改都会同步到云端，容器重启时自动恢复。默认本地数据库位于 `data/vocab.db`。
- **在线词典补全**：
  - 音标、英文释义、近反义词、英音/美音音频：Free Dictionary API（Wiktionary 数据）
  - 带中文翻译的真实例句：Tatoeba
  - 中文参考释义：MyMemory
  - 常见词形：根据词典词性自动推导（名词复数、动词三单/现在分词/过去式/过去分词、形容词比较级/最高级/副词等），并可手动补充
- **在线例句搜索**：每个词条详情内提供 Bing、剑桥词典、有道词典直达链接。
- **单词库**：按日期归档，按关键词、日期、掌握状态筛选，按录入时间 / 字母 / 复习到期时间排序。
- **期末冲刺**：闪卡式复习，先回忆再翻面；按「忘记了 / 有点模糊 / 记得清楚 / 脱口而出」自动安排 0、1、2、5、7、10、14 天等复习间隔。
- **每日英语议论文**：每天保存一篇作文题目和正文；按四级写作 15 分制（折算 106.5 分）从切题与内容、结构与连贯、词汇与表达、语法与规范四个维度评分，输出分项得分、问题清单、提分建议、语法纠错稿和表达润色稿；按日期形成作文档案，并支持导出作文 CSV。
- **数据导出**：一键导出 CSV（Excel 可直接打开）和完整 JSON 备份。
- **公网访问保护**：设置 `APP_PASSWORD` 后，所有词库与作文接口都需要登录；密码使用 HMAC 签名会话 Cookie，登录失败有限流。
- **免费固定网址部署**：推荐 Vercel Hobby + Supabase 云数据库（固定 `https://...vercel.app`）；也支持零账号的本机固定子域名隧道。
- **响应式界面**：电脑端侧边栏 + 手机端底部导航，手机也能录入和复习。

## 目录结构

```text
vocab-review-book/
├── app.py                 # HTTP 服务、路由、登录保护
├── database.py            # SQLite 数据层与复习算法
├── dictionary.py          # 在线词典、例句、翻译、词形推导
├── essay_grader.py        # 四级议论文评分、语法纠错与润色
├── cloud_store.py         # Supabase REST 云同步
├── api/index.py           # Vercel Python Serverless 入口
├── vercel.json            # Vercel 路由与函数配置
├── supabase-setup.sql     # Supabase 数据表初始化脚本
├── docker_entrypoint.py   # 容器启动时修正持久卷权限并降权运行
├── static/
│   ├── index.html         # 页面结构
│   ├── styles.css         # 视觉样式与响应式布局
│   ├── app.js             # 前端交互
│   ├── favicon.svg
│   └── manifest.webmanifest
├── tests/test_system.py   # 自动化测试
├── Dockerfile
├── docker-compose.yml
├── render.yaml            # Render 公网部署蓝图
├── .env.example
├── start.bat              # Windows 本地启动脚本
└── requirements.txt
```

## 一、本机运行（最快）

要求：Python 3.10 或更高版本。项目没有第三方 Python 依赖，不需要 `pip install`。

### Windows

双击 `start.bat`，或在 PowerShell 中运行：

```powershell
cd outputs\vocab-review-book
python app.py
```

浏览器打开：<http://127.0.0.1:8000>

本机模式默认不要求密码，数据库保存为 `data/vocab.db`。如果只想在本机使用，这已经足够。

### macOS / Linux

```bash
cd vocab-review-book
python3 app.py
```

可选环境变量：

```bash
APP_PASSWORD='你的访问密码' APP_SECRET='一段随机长字符串' python3 app.py
```

启动后控制台会显示本地地址、数据库路径和访问保护状态。

## 二、部署到公网

> 网站本身已支持公网部署，但需要你自己的托管平台账号才能获得真实公网域名。下面两种方式任选其一。

### 方式 A：Vercel 免费固定网址 + Supabase 云数据库（推荐）

仓库已包含 `vercel.json` 和 `api/index.py`，可以把 Python 后端部署为 Vercel Serverless Function：

- 免费 Hobby 套餐，固定 HTTPS 网址：`https://项目名.vercel.app`
- 不需要购买持久磁盘
- 数据保存到 Supabase 免费云数据库，每次请求前自动刷新云端状态
- `CLOUD_REFRESH_EACH_REQUEST=1` 可避免多实例缓存不一致

步骤：

1. 在 Supabase 创建免费项目，并运行 `supabase-setup.sql` 创建 `vocab_cloud_state` 表。
2. 在 Supabase 获取 `Project URL` 和 `Publishable/Anon Key`。
3. 把项目推送到 GitHub，在 Vercel 中 Import 该仓库。
4. 配置环境变量：
   - `APP_PASSWORD`：网站访问密码
   - `APP_SECRET`：32 位以上随机字符串
   - `SUPABASE_URL`：Supabase Project URL
   - `SUPABASE_ANON_KEY`：Supabase Publishable/Anon Key
   - `CLOUD_STATE_ID=vocab_review_book_v1`
   - `DB_PATH=/tmp/vocab.db`
   - `COOKIE_SECURE=1`
   - `ONLINE_GRAMMAR_CHECK=1`
   - `CLOUD_REFRESH_EACH_REQUEST=1`
5. Deploy，完成后获得固定 `https://...vercel.app` 地址。

### 方式 B：零账号固定子域名隧道（当前电脑需保持开机）

适合暂时无法登录云平台时使用，不需要 Render 或银行卡：

```bash
# 本机服务
python app.py

# 另一个终端：固定子域名隧道
npx localtunnel --port 8000 --subdomain vocab-tzhc23
```

固定地址为 `https://vocab-tzhc23.loca.lt`。首次在浏览器打开时，localtunnel 会显示防钓鱼提示，需要输入页面显示的隧道主机 IP 后点击 Continue；随后网站仍由本站密码保护。该地址要求运行 Python 和隧道的电脑保持开机联网，电脑关机或断网时不可访问。

### 方式 C：任意云服务器 / VPS + Docker

要求：已经安装 Docker 和 Docker Compose，服务器有公网 IP，并建议绑定域名。

```bash
cd vocab-review-book
cp .env.example .env
```

编辑 `.env`：

```dotenv
APP_PASSWORD=请换成一个足够长的私人密码
APP_SECRET=请换成一个至少32位的随机字符串
DB_PATH=/data/vocab.db
PORT=8000
COOKIE_SECURE=1
```

启动：

```bash
docker compose up -d --build
```

此时可通过 `http://服务器IP:8000` 访问；正式公开使用建议用 Caddy / Nginx 配置 HTTPS 反向代理。Caddy 示例：

```caddyfile
你的域名.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

需要放行 80/443（如果用反向代理）或 8000 端口，并确保服务器允许访问以下外网地址：

- `api.dictionaryapi.dev`
- `tatoeba.org`
- `api.mymemory.translated.net`
- `api.languagetool.org`（作文在线语法检查；不可用时自动回退到本机规则）
- `*.supabase.co`（云数据库同步）

本地 SQLite 数据库保存在 Docker 命名卷 `vocab-data` 的 `/data/vocab.db` 中；如果同时配置了 Supabase 环境变量，则每次修改也会同步到云端，容器重建后可自动恢复。备份可执行：

```bash
docker compose cp vocab-review-book:/data/vocab.db ./vocab-backup.db
```

## 三、环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_PASSWORD` | 空 | 访问密码。**公网部署必须设置**；为空时不启用登录保护，仅适合本机。 |
| `APP_SECRET` | 根据密码派生 | 会话 Cookie 的 HMAC 密钥。公网部署建议单独设置 32 位以上随机字符串。 |
| `HOST` | `0.0.0.0` | 监听地址。 |
| `PORT` | `8000` | 服务端口，云平台会自动注入。 |
| `DB_PATH` | `./data/vocab.db` | 本地 SQLite 缓存路径。Vercel 等临时文件系统使用 `/tmp/vocab.db`。 |
| `SUPABASE_URL` | 空 | Supabase 项目 URL，例如 `https://xxxx.supabase.co`。设置后启用云同步。 |
| `SUPABASE_ANON_KEY` | 空 | Supabase Publishable / Anon Key（不要使用 `service_role`）。 |
| `CLOUD_STATE_ID` | `vocab_review_book_v1` | 个人云端状态记录 ID，与 SQL 策略中的 ID 保持一致。 |
| `COOKIE_SECURE` | 空 | 设为 `1` 时 Cookie 仅通过 HTTPS 发送；公网部署建议设为 `1`，本机 HTTP 保持为空。 |
| `ONLINE_GRAMMAR_CHECK` | `1` | 设为 `1` 时使用 LanguageTool 在线检查作文语法；设为 `0` 只用本机规则。在线接口不可用时也会自动回退。 |

## 四、数据与备份

- 每次录入、修改笔记、补充变形、刷新在线词典、复习评分都会立即写入 SQLite。
- 配置 `SUPABASE_URL` 和 `SUPABASE_ANON_KEY` 后，每次修改还会把完整快照同步到 Supabase 的 `vocab_cloud_state` 表；服务重启时先从云端恢复。
- 首次使用 Supabase 时，需要在 SQL Editor 中运行项目根目录的 `supabase-setup.sql`。
- 网页顶部/侧边栏的 **导出词库 CSV** 可导出可用 Excel 打开的词库。
- 单词库页的 **备份 JSON** 导出完整结构化数据，包含词条与复习记录。
- 作文及其评分报告、纠错稿、润色稿同样保存在 SQLite 中；JSON 备份包含 `words`、`reviews` 和 `essays`。
- 云平台只运行服务，数据保存在 Supabase；请不要删除或暂停 Supabase 项目，长期未使用可先在控制台恢复项目。
- 项目没有内置多用户协作；它是个人复习册，所有持有同一访问密码的人看到的是同一个词库。若要给多人使用，建议每人部署一份。

## 五、在线数据来源与注意事项

- 在线补全依赖服务器所在网络能够访问第三方免费接口。若某个来源限流或临时不可用，单词仍会先保存，词条状态会显示「部分补全 / 补全失败」，可稍后在详情里点「刷新在线信息」重试。
- 词形为按词性和拼写规则推导的复习辅助信息，遇到不规则或学科特殊变形，可在词条详情的「补充变形」中手动添加。
- 例句来自 Tatoeba（CC BY 2.0 FR），释义/发音来自 Wiktionary 数据（具体许可见词条内来源链接），中文参考来自 MyMemory。在线内容仅供学习参考，考试以教材和老师要求为准。
- 公共免费 API 不适合高并发；个人每天几十个词的使用量通常足够。

## 六、四级议论文评分与修改

- **评分标准**：采用四级写作常见的 15 分制，并折算为 106.5 分。报告给出四舍五入到 0.5 分的总评和四个维度：
  1. 切题与内容（3.5 分）：题目关键词覆盖、中心论点、例证、反方/让步和篇幅；
  2. 结构与连贯（3.5 分）：段落数量、段落平衡、逻辑衔接、递进/转折/因果和结尾；
  3. 词汇与表达（4.0 分）：词汇多样性、四级议论文高频词、词长、重复和口语化表达；
  4. 语法与规范（4.0 分）：主谓一致、时态、冠词、拼写、标点、句式变化和错误密度。
- **篇幅规则**：常见建议为 120–180 词（30 分钟）。过短或过长会按完整性规则下调或提示，具体原因会写入评分报告。
- **在线语法检查**：默认把作文正文发送到 LanguageTool 免费检查接口，返回的拼写/语法/标点问题会结合本机规则一起处理。接口不可用时自动改用本机规则，作文仍可正常保存和评分。
- **修改稿**：
  - 「纠错稿」修正拼写、语法、大小写、标点和部分冠词/主谓一致问题；
  - 「润色稿」在纠错稿基础上把口语化缩写改为完整形式，并替换部分模板化/过于简单的表达（如 `In my opinion → From my perspective`、`very important → vital`）。
  - 自动修改不会替你虚构论据；提分建议会给出可套用的四级句型，仍需结合自己的真实观点补写。
- **等级参考**：13–15 优秀（14 分档）；10–12.5 良好（11 分档）；7–9.5 中等（8 分档）；4–6.5 及格边缘（5 分档）；1–3.5 需重写（2 分档）。
- **隐私提示**：作文正文会保存在你的 SQLite 数据库中；关闭页面上的「在线语法检查」或设置 `ONLINE_GRAMMAR_CHECK=0` 后，正文不会发送给 LanguageTool。

## 七、安全说明

- 公网部署前务必同时设置 `APP_PASSWORD` 和独立的 `APP_SECRET`。
- 登录成功后使用 `HttpOnly`、`SameSite=Lax` 的签名 Cookie；HTTPS 环境自动加 `Secure`。
- 所有修改接口要求 `application/json`，并检查同源 `Origin`，降低跨站请求伪造风险。
- 登录失败按 IP 限制为 5 分钟内最多 10 次（部署在反向代理后请确保代理传递真实客户端 IP）。
- 页面响应带 CSP、`X-Frame-Options: DENY`、`nosniff` 等安全头。
- 若密码可能泄露，立即更换 `APP_PASSWORD`；若同时更换 `APP_SECRET`，所有旧会话立即失效。

## 八、运行测试

```bash
cd vocab-review-book
python -m unittest discover -s tests -v
node --check static/app.js   # 如果本机安装了 Node.js
```

测试覆盖：批量解析、词形推导、词典响应整理、SQLite 持久化、Supabase 云同步序列化、筛选、复习间隔、四级作文评分与纠错、作文档案、CSV/JSON 导出、登录保护、接口主流程和跨站修改拦截。

## 九、复习算法简介

- 新词掌握度 `0`，到期日为录入日期，因此当天即可复习。
- 评分后更新掌握度 `0–3` 和下次复习日期：
  - **忘记了**：掌握度 -1，当天稍后再次出现；
  - **有点模糊**：1 / 2 / 4 天后复习；
  - **记得清楚**：2 / 5 / 10 天后复习；
  - **脱口而出**：3 / 7 / 14 天后复习。
- 掌握度达到 `3` 时显示为「已掌握」，但仍会按照较长的间隔继续安排复习，避免考前遗忘。
- 每次评分都会写入 `reviews` 表，便于以后扩展统计图表。

## 十、常见问题

**Q：为什么录入后显示「补全失败」？**  
A：单词已经成功保存，只是服务器当时无法访问某个在线接口。先检查部署平台是否允许外网请求，稍后在词条详情点击「刷新在线信息」即可。

**Q：发音没有声音？**  
A：优先播放词典提供的英音/美音 MP3；若音频加载失败，会回退到浏览器自带的英文语音合成。部分手机浏览器要求先点击页面后才能播放声音。

**Q：为什么推荐 Vercel 而不是 Render？**  
A：Render 目前即使选择免费实例，创建服务时也可能要求先绑定付款方式；Vercel Hobby 可以免费托管本项目的 Python Serverless 版本且无需银行卡。无论使用哪个平台，数据都保存在 Supabase。

**Q：可以直接用 `python app.py` 放到公网吗？**  
A：它监听 `0.0.0.0`，在放行端口的服务器上可以直接访问，但正式公网环境请放在 HTTPS 反向代理之后，并设置 `APP_PASSWORD`、`APP_SECRET`。
