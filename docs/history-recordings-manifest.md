# 历史录音索引清单格式说明（给小鱼归档与导出用）

本说明约定从有道云笔记导出并归档到 Google Drive `好多鱼录音/03-历史录音` 的历史录音索引清单格式，供网站「历史录音」模块做只读预检、精确去重、疑似重复识别和断点续导使用。

> **注意**：原声文件保存在 Google Drive `好多鱼录音/03-历史录音` 下，不要上传到 Cloudflare 音频暂存库；清单文件也不要提交进公开代码仓库。

---

## 一、文件与编码要求

- **文件编码**：UTF-8（无 BOM；导入工具也兼容带 UTF-8 BOM 的文件）。
- **文件格式**：推荐单个 JSON 文件（`.json`），顶层结构见下方示例；也兼容 JSON Lines（`.jsonl`，每行一个条目 JSON 对象）。
- **云盘归档根目录**：`好多鱼录音/03-历史录音`。建议下级按原始录音月份建目录（如 `2019-05/文件名.m4a`），日期不确定的放进 `日期待核/文件名.m4a`。

---

**制作方不用查云盘编号。** 云盘定位只需给相对路径，仍须提供原件 SHA-256。文件名和目录名必须与 Drive 一字不差，包括空格、大小写和 Unicode 编码。子目录最多 3 层，不能叫 `versions`。东京维护端获准后再用只读工具按路径和 SHA-256 核对并补编号，重名匹配不唯一、无法下载或校验不符都停下人工核对。

## 二、单条记录字段约定

每条记录是一个 JSON 对象，字段如下：

| 字段名 | 必填 | 类型 | 格式与填法说明 |
| --- | --- | --- | --- |
| `source_id` | 是 | `string` | 有道云笔记源记录唯一 ID（笔记 ID 或附件资源唯一 ID），1～180 个可见字符，整份清单内不可重复。用于精确去重和重复导入幂等识别。 |
| `title` | 是 | `string` | 原始标题（去首尾空白后非空，最长 200 字）。原笔记无标题时填 `"未命名录音"`，不编造标题。 |
| `recorded_date` | 是 | `string \| null` | **原始录音日期**（北京时间公历日 `"YYYY-MM-DD"`，如 `"2019-05-12"`）。**严禁用导出时间或导入时间顶替**；原始日期不确定或只有年月没有具体日时，必须填 `null`。 |
| `date_status` | 是 | `string` | 日期确定状态枚举：<br>• `"confirmed"`：原始日期确切（此时 `recorded_date` 必须是合法的 `"YYYY-MM-DD"`）<br>• `"pending"`：日期待核（此时 `recorded_date` 必须为 `null`，网站不会当成录音日期，只按 `raw_date_hint` 里的线索分组，见该字段） |
| `duration_ms` | 是 | `integer \| null` | 音频时长（毫秒，非负整数，例如 95.4 秒填 `95400`）。解码/时长异常无法确定准确时长，或未取得音频时填 `null`。 |
| `sha256` | 是 | `string \| null` | 云盘原声文件的 SHA-256 校验值，64 位小写十六进制（`[0-9a-f]{64}`）。仅当 `status` 为 `"missing_audio"`（未取得音频）时填 `null`；其余有原件的条目（含解码/时长异常但保留原件的条目）均须填写实际文件 SHA-256。 |
| `drive_rel_path` | 是 | `string \| null` | 相对于 `好多鱼录音/03-历史录音/` 的云盘相对路径（用正斜杠 `/`，不含 `..`，含音频文件名，如 `"2019-05/2019-05-12_读书随想.m4a"` 或 `"日期待核/旧录音_01.mp3"`）。仅当 `status` 为 `"missing_audio"` 时填 `null`。 |
| `status` | 是 | `string` | 重复或异常状态枚举（见第三节）：`"normal"`、`"decode_anomaly"`、`"duration_anomaly"`、`"missing_audio"`、`"suspected_duplicate"`。 |
| `drive_file_id` | 制作方选填 | `string \| null` | 云盘中该音频文件的 Google Drive File ID（`[A-Za-z0-9_-]{1,180}`）。预检可暂缺，正式导入新增原件前须补齐，网站凭此 ID 加父目录链和 `sha256` 逐层核验后流式回听；`missing_audio` 填 `null`。 |
| `drive_folders` | 选填 | `string[]` | 从音频所在父目录往上数到 `03-历史录音` 的各层 Drive Folder ID 数组（最多 4 个，如 `[月目录ID, 历史录音目录ID]`），仅用于回听并发预取加速，网站仍逐层向 Google 核验父目录名和根目录。 |
| `md5` | 选填 | `string \| null` | 原声文件的 32 位小写十六进制 MD5。旧档缺 SHA-256 而 MD5 相同仅提示待核。 |
| `bytes` | 选填 | `integer \| null` | 原声文件字节大小（正整数）；`missing_audio` 填 `null`。 |
| `mime_type` | 选填 | `string \| null` | 音频 MIME 类型（如 `"audio/mp4"`、`"audio/mpeg"`、`"audio/wav"`、`"audio/amr"`）。 |
| `raw_date_hint` | 选填 | `string \| null` | `date_status` 为 `"pending"` 时的原始时间线索备注（如 `"原笔记仅记 2018 年秋"`，最长 120 字），仅展示供主人核对，不自动当成日期。网页从中取完整的 `YYYY-MM-DD`：只有一天的按线索年月分组并标「待核」，出现不同日期的单列「日期线索冲突」，没有完整日期的留在「日期待核」。 |
| `duplicate_of` | 选填 | `string \| null` | 当 `status` 为 `"suspected_duplicate"` 时，填入疑似对应的另一条 `source_id`（最长 180 字）。 |
| `note` | 选填 | `string \| null` | 异常或重复的简短技术说明（最长 300 字，如 `"容器头时长字段为 0，原件完整保留"`、`"导出包无音频二进制"`、`"疑似与 yd-018 为同一录音转码"`）。请勿在此字段填入私人笔记正文。 |

网站仅对 `bytes` 和 `mime_type` 做格式检查，MD5 只用于辅助判断，不保存这三项。备注和重复关系仅供索引核对，页面不展示备注和对象标题。关联到可见旧录音的条目不重复列在历史页，预检显示关联数。

支持的音频扩展名：`.mp3`、`.m4a`、`.mp4`、`.wav`、`.aac`、`.ogg`、`.opus`、`.webm`、`.amr`、`.flac`。

---

## 三、`status` 状态枚举与特殊条目填法

1. **`"normal"`（正常录音）**
   - 原件已存入 `好多鱼录音/03-历史录音/...`，有真实的 `sha256` 和 `drive_rel_path`。
2. **`"decode_anomaly"`（解码异常，保留原件）**
   - 用于原始音频存在局部帧损坏或编码头异常但仍保留原件的条目：照实填 `sha256`、`drive_rel_path`，`duration_ms` 测不准可填 `null`，在 `note` 写明异常现象。网站会保留原件下载与尝试播放，并显示醒目的「解码异常 · 保留原件」标记。
3. **`"duration_anomaly"`（时长异常，保留原件）**
   - 用于原始文件头记录时长异常（如显示 0 秒、负数或明显失真）但保留原件的条目：照实填 `sha256`、`drive_rel_path`，无法采信的时长将 `duration_ms` 填 `null`（或实测值并在 `note` 注明原头异常）。网站显示「时长异常 · 保留原件」标记。
4. **`"missing_audio"`（未取得音频，不可播放，不造假）**
   - 用于有道导出包里只有笔记/附件记录而未取得音频文件的条目：**`sha256`、`drive_rel_path`、`drive_file_id`、`bytes`、`duration_ms` 全部填 `null`**，绝不放空文件或伪造音频。网站仅保留标题与源记录索引，明确显示「未取得原声（不可播放）」，不展示播放器。
5. **`"suspected_duplicate"`（疑似重复待核：转码或分段）**
   - 同一录音的转码版（编码/码率不同导致 `sha256` 不同）或分段版：列为 `"suspected_duplicate"`，可在 `duplicate_of` 填写关联的 `source_id`、`note` 写明「转码」或「分段」。
   - 若小鱼未显式标出，网站预检时也会按「同标题/分段标题 + 同日 + 相近时长（不同 SHA-256）」自动列为疑似重复待核，不会误删。

---

## 四、虚构清单示例（仅结构演示，全部为合成数据）

```json
{
  "schema_version": 1,
  "source_system": "youdao_note",
  "drive_root": "好多鱼录音/03-历史录音",
  "generated_at": "2026-12-25T00:00:00Z",
  "total_count": 4,
  "items": [
    {
      "source_id": "yd-synth-0001",
      "title": "合成样本：晨间散步随想",
      "recorded_date": "2019-05-12",
      "date_status": "confirmed",
      "duration_ms": 126000,
      "sha256": "1111111111111111111111111111111111111111111111111111111111111111",
      "md5": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "bytes": 1024000,
      "mime_type": "audio/mp4",
      "drive_rel_path": "2019-05/2019-05-12_晨间散步随想.m4a",
      "status": "normal",
      "note": null
    },
    {
      "source_id": "yd-synth-0002",
      "title": "合成样本：年份不详读书录音",
      "recorded_date": null,
      "date_status": "pending",
      "raw_date_hint": "原导出目录无日期字段",
      "duration_ms": 84000,
      "sha256": "2222222222222222222222222222222222222222222222222222222222222222",
      "drive_rel_path": "日期待核/年份不详读书录音.mp3",
      "status": "normal",
      "note": null
    },
    {
      "source_id": "yd-synth-0003",
      "title": "合成样本：采样头损坏原件",
      "recorded_date": "2020-08-03",
      "date_status": "confirmed",
      "duration_ms": null,
      "sha256": "3333333333333333333333333333333333333333333333333333333333333333",
      "drive_rel_path": "2020-08/2020-08-03_采样头损坏原件.aac",
      "status": "decode_anomaly",
      "note": "原始 AAC 容器头损坏，原件完整保留"
    },
    {
      "source_id": "yd-synth-0004",
      "title": "合成样本：仅存笔记条目的空附件",
      "recorded_date": "2018-11-19",
      "date_status": "confirmed",
      "duration_ms": null,
      "sha256": null,
      "drive_rel_path": null,
      "drive_file_id": null,
      "status": "missing_audio",
      "note": "有道导出包中未取得音频二进制"
    }
  ]
}
```

---

## 五、预检与断点续导（须另获批准）

东京维护端使用 Node 24。原清单、凭证和输出只留在私有环境。东京先用只读工具补齐编号，以下网站预检与执行均用补齐后的清单。工具每 50 条分组，逐组预检完才开始写入，每组序列化后最多 256 KiB。组间的疑似重复在实际写入时复核。同一清单内相同源编号只保留一行，分段各用独立附件 ID。

1. 离线校验不联网。运行 `node scripts/history-recordings-import.mjs --manifest /private/manifest.json --validate`。
2. 由站长单独配置维护端和网站共享的专用环境变量 `HISTORY_RECORDINGS_IMPORT_TOKEN`（至少 32 字符），不要填进命令或清单。只读预检时关闭 `HISTORY_RECORDINGS_APPLY`，运行以下命令。

```sh
node scripts/history-recordings-import.mjs --manifest /private/manifest.json --preview --origin https://haoduoyu.xyz
```

输出按清单顺序从 1 编号，核对文件 SHA-256、每行日期和异常状态。已有来源为 `existing`，同文件另一来源为 `link`，新增为 `create`。同一来源已有原件的文件校验值变化（`conflict`）或新增原件缺编号（`need_file_id`）会阻止整批导入。疑似转码、分段只标记待核，原件各自保留。预检只读网站已有索引，不验证 Google 文件是否可读。

3. 获准后才临时开启 `HISTORY_RECORDINGS_APPLY=1`，把下方占位文字换成已核对的整份清单文件 SHA-256。工具再次预览，网站每次最多处理 25 条。中断后原样重跑，网站按已落库的源编号和关联回执跳过已完成项。完成后关闭写开关并移除专用凭证。

```sh
node scripts/history-recordings-import.mjs --manifest /private/manifest.json --apply --confirm-apply 核对过的文件摘要 --origin https://haoduoyu.xyz
```


## 六、单独更正历史索引

预检的「有改动」会列出字段名，普通导入只跳过这些行。缺原件后补齐时，填真实路径和校验值、改状态并重新补号。若原件已关联到别的录音，先人工核对。普通导入仍能处理其他行。

仅在主人确认后，用预览的行号（从 1 开始）和**整份补号后文件**的 SHA-256 单独更正。以下以第 2 条为例。更正接口同样需要写开关，且只接受单条历史索引的独立预览凭证。日期、标题、时长、状态、备注和云盘位置可更正。不能替换已有原件的 SHA-256，不能修改旧录音或关联目标。完成后再预检并关写开关，私下保留最新版清单。

```sh
node scripts/history-recordings-import.mjs --manifest /private/manifest.json --correct 2 --confirm-correction 核对过的文件摘要 --origin https://haoduoyu.xyz
```
