# 中文公版书目

书目收录 43 种中文原典，书名、作者、分类和别名可离线搜索。正文按需取回，保留底本字形，以繁体为主。搜索支持这批书名、作者的简繁混写。目录和校验值都在仓库里，仓库不存整本书。

## 来源和使用范围

依据 [Project Gutenberg 离线书目](https://www.gutenberg.org/ebooks/offline_catalogs.html) 中的中文文本记录，人工筛选旧作并核对作者、书名、编号和正文。元数据的公有领域说明见[机器访问政策](https://www.gutenberg.org/policy/robot_access.html)。每个编号都可对应到书目页，例如 [24264《红楼梦》](https://www.gutenberg.org/ebooks/24264)、[23950《三国志演义》](https://www.gutenberg.org/ebooks/23950)。

依据[授权条款第 1.C、1.D 节](https://www.gutenberg.org/policy/license.html)处理在美国不受著作权限制的原作。只提供去除项目名称、授权外框与制作信息后的原典正文。这里的引用用于记录出处。未采用明确受限的作品、来源不明的现代译注及明显错配的版本。公版状态有地域差异，在美国以外使用或再发行时还要核对当地规则。

保留各底本原有的篇目范围。《水浒传》为楔子加七十回，《浮生六记》为现存四卷，《古文观止》保留十二卷所收各篇，略去底本另外附加的选文。程序将固定字宽的部分断行合并，整理回目、分篇和篇名编号。个别录入错字、缺字和字体不支持的异体字仍可能存在，不作为校勘本。

## 取书和核验

遵守[网站使用条款](https://www.gutenberg.org/policy/terms_of_use)，读者打开书时由服务端依次尝试[官方镜像列表](https://www.gutenberg.org/dirs/MIRRORS.ALL)中的 Old Dominion University 与 University of Waterloo。仅从本地目录解析受信书号，禁止跳转。不会将读者的请求头、账号、搜索词、进度或书架交给书源。镜像能看到请求的公开书号。

原文单次请求上限 4 MiB、每个镜像最多等待 9 秒。Worker 可在边缘缓存公共镜像内容 7 天，返回给阅读页的响应标为私有且禁止 HTTP 缓存。正文按 UTF-8 严格解码，校验编号、首尾标记与 SHA-256，再排版为纯文本。两个镜像都不可用或都与核对过的版本有差异时，阅读页会提示重试。

正式阅读器支持在设备上排版。程序先按 `ranges.json` 中的起点和长度取得已审核的原典正文，逐字节核对 SHA-256 成功后才返回。浏览器另核对规范化后的全文摘要再排版。镜像页头变化导致范围不符时，回到逐项解析和规范化核对流程。新增书目后可在 `reading` 目录运行 `node library/measure.mjs` 重新测量两个镜像，只记录匹配既有全文摘要的范围。

在 reading 目录下可运行离线测试。

```sh
node --test tests/library.test.mjs
```

手动检查镜像时按需指定书号，默认只查《论语》。脚本用站内同一取书函数与阅读器，输出字节数、章节总数和首尾篇名，不落盘。多本顺序检查，间隔两秒。

```sh
node library/verify.mjs lib-24264 lib-23950
```

更换版本时先重新检查原作、署名、授权外框、首尾篇目与两处镜像的内容。确认是同一本书后使用 edition.mjs 中的 fingerprint(extractBody(text, number)) 更新 fingerprints.mjs 的对应条目，重新检查阅读目录。正文变化时不会自动改写校验值。
