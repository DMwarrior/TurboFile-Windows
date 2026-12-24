/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

export type TurboFileChangeKind = 'feature' | 'fix' | 'performance' | 'improvement';

export interface ITurboFileRelease {
	readonly version: string;
	readonly date: string;
	readonly introduction?: readonly string[];
	readonly changes: readonly { readonly kind: TurboFileChangeKind; readonly title: string; readonly text: string }[];
}

function change(kind: TurboFileChangeKind, title: string, text: string) {
	return { kind, title, text };
}

/** Match by installed version, even when the update feed is unavailable. */
export const turboFileReleaseNotes: readonly ITurboFileRelease[] = [
	{
		version: '2.0.4',
		date: '2026-12-24',
		changes: [
			change('fix', localize('turbofile.release204.title0', "软链接目录"), localize('turbofile.release204.change0', "双击或按 Enter 可以进入指向目录的软链接。地址栏保留链接路径，返回上级时回到链接所在目录。修复直接输入远程链接路径时列表显示为空的问题。")),
			change('improvement', localize('turbofile.release204.title1', "搜索窗口"), localize('turbofile.release204.change1', "左右面板可独立搜索。窗口支持拖动、调整大小和最小化，点击面板上的搜索按钮可恢复结果。默认搜索当前目录及子目录，也可选择仅搜当前目录。")),
			change('performance', localize('turbofile.release204.title2', "文件名搜索"), localize('turbofile.release204.change2', "优化 Windows 和 Linux x64 服务器上的 Rust 搜索，边扫描边显示结果。窗口底部显示匹配数量、扫描进度和耗时。"))
		]
	},
	{
		version: '2.0.3',
		date: '2026-12-23',
		changes: [
			change('performance', localize('turbofile.release203.title0', "传输与资源占用"), localize('turbofile.release203.change0', "文件夹和多文件任务可边传输边统计大小。根据设备资源调整并发与缓冲，减少低配置 Windows 设备的内存压力。")),
			change('improvement', localize('turbofile.release203.title1', "传输进度"), localize('turbofile.release203.change1', "改进同设备复制、移动和中转的进度反馈。移除速度曲线，加粗进度条，保留实时速度、已传容量和预计剩余时间。")),
			change('feature', localize('turbofile.release203.title2', "图片预览"), localize('turbofile.release203.change2', "单击底部文件名即可复制完整名称，也可以从右键菜单复制。缩小切图控件，移除顶部工具按钮的背景。")),
			change('improvement', localize('turbofile.release203.title3', "设备管理与终端"), localize('turbofile.release203.change3', "设备卡片随窗口宽度自动排列，每行最多显示 10 台设备。终端标签直接显示设备名称。"))
		]
	},
	{
		version: '2.0.2',
		date: '2026-12-21',
		introduction: [
			localize('turbofile.release202.intro', "v2.0.2 改进了空格快速预览，并修复部分 NAS 单文件上传失败的问题。")
		],
		changes: [
			change('improvement', localize('turbofile.release202.look.title', "空格快速预览"), localize('turbofile.release202.look', "扩大预览窗口，保留 DOCX 的标题、列表、表格和常用文字格式。图片以窗口中心缩放，支持放大后拖动。")),
			change('fix', localize('turbofile.release202.nas.title', "NAS 文件传输"), localize('turbofile.release202.nas', "识别 SSH 与 SFTP 下不同的个人目录路径。大文件上传时核对临时文件大小，再替换目标文件。")),
			change('performance', localize('turbofile.release202.progress.title', "传输进度"), localize('turbofile.release202.progress', "恢复 NAS 大文件的进度跟踪，合并密集的进度通知，为单项和批量任务补齐完成通知。"))
		]
	},
	{
		version: '2.0.1',
		date: '2026-12-18',
		introduction: [
			localize('turbofile.release201.intro', "v2.0.1 修复了终端面板意外隐藏和单侧图片预览底部留空的问题。")
		],
		changes: [
			change('fix', localize('turbofile.release201.terminal.title', "终端面板"), localize('turbofile.release201.terminal', "通过快捷键或面板新建终端、重新展开面板后，切换传输标签页再返回可恢复对应终端。手动收起的面板保持收起。")),
			change('fix', localize('turbofile.release201.preview.title', "图片预览"), localize('turbofile.release201.preview', "单侧和双侧图片预览自动隐藏底部任务栏，画面延伸至窗口底部。关闭最后一张预览后恢复原来的任务栏设置。"))
		]
	},
	{
		version: '2.0.0',
		date: '2026-12-18',
		introduction: [
			localize('turbofile.release200.intro', "v2.0.0 带来快速预览、文件搜索、图片浏览与目录读取方面的改进。引入 Rust 加速关键处理环节，并完善 NAS 传输、Windows 粘贴及界面操作体验。")
		],
		changes: [
			change('feature', localize('turbofile.release200.quickLook.title', "空格快速预览"), localize('turbofile.release200.quickLook', "选中文件后按空格即可快速查看图片、PDF、Word、Excel、PowerPoint、文本、音视频及压缩包等支持的内容，支持键盘切换。旧版 Office 等格式可查看文件信息或系统缩略图。")),
			change('feature', localize('turbofile.release200.search.title', "快速文件搜索"), localize('turbofile.release200.search', "Ctrl + F 支持文件名模糊匹配，可选择仅搜索当前目录或递归搜索其子目录，支持本地和远程设备。")),
			change('feature', localize('turbofile.release200.image.title', "图片预览增强"), localize('turbofile.release200.image', "新增适应窗口缩放、单侧图片预览和独立双栏对比。RGB 检查显示像素网格，图片网格内可直接按文件大小排序。")),
			change('feature', localize('turbofile.release200.shortcuts.title', "快捷键说明"), localize('turbofile.release200.shortcuts', "视图和帮助菜单提供快捷键说明，按功能分组展示常用操作和按键组合。")),
			change('performance', localize('turbofile.release200.rust.title', "Rust 加速"), localize('turbofile.release200.rust', "使用 Rust 原生程序与 WebAssembly 优化 Windows 目录读取、文件名搜索及 BMP 缩略图处理，并保留兼容路径。")),
			change('performance', localize('turbofile.release200.grid.title', "图片网格加载"), localize('turbofile.release200.grid', "优化首屏图片加载、远程批量读取及后台解码，减少重复请求和界面等待，适配低性能设备。")),
			change('fix', localize('turbofile.release200.remote.title', "远程目录读取"), localize('turbofile.release200.remote', "改进远程目录超时恢复和并发控制，减少异常连接造成的目录加载失败。")),
			change('fix', localize('turbofile.release200.nas.title', "NAS 路径与传输"), localize('turbofile.release200.nas', "识别 NAS SFTP 用户目录别名，复制路径时支持按配置转换，虚拟目录传输自动选择安全的 SFTP 协议。")),
			change('fix', localize('turbofile.release200.clipboard.title', "Windows 文件粘贴"), localize('turbofile.release200.clipboard', "修复从 Windows 资源管理器复制文件或文件夹后无法直接粘贴到文件面板的问题。")),
			change('improvement', localize('turbofile.release200.zip.title', "远程压缩"), localize('turbofile.release200.zip', "服务器压缩操作默认生成 ZIP 文件，完善归档处理。")),
			change('improvement', localize('turbofile.release200.appearance.title', "界面细节"), localize('turbofile.release200.appearance', "精简文件工具栏、调整左侧栏宽度和设备表单顺序，优化浅色主题、选中配色及图片预览全屏显示。")),
			change('improvement', localize('turbofile.release200.release.title', "更新与安装"), localize('turbofile.release200.release', "更新内容弹窗仅展示本次版本，支持分类展示与平滑滚动。优化安装包压缩设置。"))
		]
	},
	{
		version: '1.177.0',
		date: '2026-11-18',
		introduction: [
			localize('turbofile.release177.intro', "v1.177.0 改进了远程文档保存和 Windows 文件拖拽。编辑远程文件后，极速传会先核对临时文件的内容，再替换原件。"),
			localize('turbofile.release177.desktop', "如果只需要文件名，可以直接在右键菜单中选择“复制文件名称”，无需再从完整路径中手动截取。")
		],
		changes: [
			change('fix', localize('turbofile.release177.document.title', "远程文档保存"), localize('turbofile.release177.document', "修复远程文档保存后偶发无法重新打开的问题。核对临时文件内容后再替换原件，校验失败时保留原文件。")),
			change('feature', localize('turbofile.release177.drag.title', "拖到资源管理器"), localize('turbofile.release177.drag', "改进文件列表到 Windows 资源管理器和桌面的拖拽交接，松开鼠标时清理浮标，远程文件确认落点后开始传输。")),
			change('feature', localize('turbofile.release177.copyName.title', "复制文件名称"), localize('turbofile.release177.copyName', "右键菜单新增“复制文件名称”，支持文件和文件夹。")),
			change('fix', localize('turbofile.release177.deviceFocus.title', "设备输入框焦点"), localize('turbofile.release177.deviceFocus', "修复添加或编辑设备时输入框偶发丢失焦点的问题。")),
			change('improvement', localize('turbofile.release177.ui.title', "窗口与标题栏"), localize('turbofile.release177.ui', "加宽更新日志并对齐两侧留白，放大关于窗口的闪电标志，简化标题栏和左下角状态区域。"))
		]
	},
	{
		version: '1.176.0',
		date: '2026-11-09',
		changes: [
			change('feature', localize('turbofile.release176.autoOpen.title', "自动打开进度面板"), localize('turbofile.release176.autoOpen', "新增“视图 → 传输时自动打开进度面板”开关，默认开启并保存选择；新任务立即替换上一任务的进度和曲线。")),
			change('improvement', localize('turbofile.release176.layout.title', "进度面板布局"), localize('turbofile.release176.layout', "取消传输按钮并入详情区域，结束后隐藏按钮，面板高度保持不变；去掉白色圆点，百分比跟随进度条前端显示。")),
			change('performance', localize('turbofile.release176.lightweight.title', "进度曲线绘制"), localize('turbofile.release176.lightweight', "进度面板复用现有采样，曲线最多保留 120 个点；窗口隐藏时暂停绘图，平滑动画使用浏览器原生播放，不额外扫描文件或请求设备。"))
		]
	},
	{
		version: '1.175.0',
		date: '2026-11-08',
		changes: [
			change('fix', localize('turbofile.release175.smoothTimeline.title', "进度条停顿"), localize('turbofile.release175.smoothTimeline', "修复进度条周期性停顿；速度曲线按最近 60 秒绘制并滚动，恢复淡蓝色阴影，与完成百分比独立显示。")),
			change('fix', localize('turbofile.release175.directPreparation.title', "直连探测"), localize('turbofile.release175.directPreparation', "修复首次直连探测尚未完成就过早切换中转的问题，探测等待可取消，已有有效缓存无需额外等待。")),
			change('feature', localize('turbofile.release175.progress.title', "实时速度曲线"), localize('turbofile.release175.progress', "底部传输信息可展开进度面板，显示实时速度曲线、已传容量和完成后的平均速度；已知总量显示百分比，未知总量不估造进度。")),
			change('improvement', localize('turbofile.release175.sftp.title', "覆盖文件保护"), localize('turbofile.release175.sftp', "增强 SFTP 覆盖文件保护，使用临时文件完成传输后再替换，避免断线、取消或写入失败破坏原有文件。")),
			change('performance', localize('turbofile.release175.connections.title', "连接与小文件传输"), localize('turbofile.release175.connections', "限制同一服务器的同时握手数量，减少批量任务启动时的连接失败；精简小文件传输的重复请求。")),
			change('fix', localize('turbofile.release175.move.title', "跨盘剪切"), localize('turbofile.release175.move', "修复跨盘剪切清理失败时误删目标副本的问题，加强目录剪切时对新增或修改文件的保护。")),
			change('fix', localize('turbofile.release175.recovery.title', "传输状态"), localize('turbofile.release175.recovery', "完善传输取消、Tar 中转结束确认和错误传播，避免失败后错误重试或误报完成。")),
			change('fix', localize('turbofile.release175.persistence.title', "设备与任务记录"), localize('turbofile.release175.persistence', "设备编辑保存失败恢复原配置与凭据；任务日志写入暂时失败时进行有界重试。")),
			change('improvement', localize('turbofile.release175.appearance.title', "路径与工具栏"), localize('turbofile.release175.appearance', "统一左右路径显示和工具栏图标尺寸，调整图标配色；进度条使用轻量平滑动画，不含粒子特效。"))
		]
	},
	{
		version: '1.174.0',
		date: '2026-10-29',
		changes: [
			change('feature', localize('turbofile.release174.import.title', "导入已有设备"), localize('turbofile.release174.import', "设备管理新增“导入已有设备”，自动识别本机保存的 SSH 连接，勾选后批量添加。")),
			change('feature', localize('turbofile.release174.sources.title', "识别本机连接"), localize('turbofile.release174.sources', "支持 OpenSSH 的 .ssh/config 和 Include 配置，以及 WinSCP、PuTTY/KiTTY 保存的 SSH 会话，列表显示配置来源。")),
			change('feature', localize('turbofile.release174.credentials.title', "加密迁移凭据"), localize('turbofile.release174.credentials', "支持迁移 WinSCP 普通保存密码和密钥路径，凭据进入加密存储，界面不显示密码明文。")),
			change('improvement', localize('turbofile.release174.duplicates.title', "重复导入"), localize('turbofile.release174.duplicates', "重复导入保留已有设备，仅补充缺失凭据，不覆盖已保存的密码；保存失败不会留下不完整的新设备。")),
			change('improvement', localize('turbofile.release174.compatibility.title', "导入兼容性"), localize('turbofile.release174.compatibility', "保留手动选择 WinSCP 配置文件入口；主密码保护、代理、跳板机、Match 条件及特殊认证配置明确提示兼容性限制。"))
		]
	},
	{
		version: '1.173.0',
		date: '2026-10-23',
		changes: [
			change('improvement', localize('turbofile.release173.tabs.title', "同名文件标签"), localize('turbofile.release173.tabs', "同名文件标签仅显示文件名，不再追加长路径；完整路径仍可通过悬停查看。")),
			change('improvement', localize('turbofile.release173.button.title', "更新入口"), localize('turbofile.release173.button', "恢复文字更新按钮，下载时持续显示真实百分比，保留悬停版本与更新内容。")),
			change('improvement', localize('turbofile.release173.progress.title', "下载进度"), localize('turbofile.release173.progress', "下载进度按真实字节每 250 毫秒刷新，显示一位小数，悬停可查看已下载和总容量。")),
			change('performance', localize('turbofile.release173.download.title', "下载与校验"), localize('turbofile.release173.download', "更新下载优先国内源，32 MiB 分片最多两路下载；取消时结束网络连接，保留校验和已完成分片复用。")),
			change('fix', localize('turbofile.release173.shell.title', "资源管理器"), localize('turbofile.release173.shell', "修复安装和启动时强制关闭 Windows 资源管理器的问题，拖拽扩展按版本隔离存放，保留任务栏和已打开的窗口。")),
			change('improvement', localize('turbofile.release173.publish.title', "安装包发布"), localize('turbofile.release173.publish', "发布流程要求同版本国内安装包验证通过后再更新 GitHub 自动更新清单，防止误发仅含海外下载地址的版本。"))
		]
	},
	{
		version: '1.172.0',
		date: '2026-10-23',
		changes: [
			change('improvement', localize('turbofile.release172.journal.title', "任务日志"), localize('turbofile.release172.journal', "任务日志持久保存复制、传输和删除记录，精简摘要并限制日志容量，恢复顶部状态统计。")),
			change('feature', localize('turbofile.release172.monitor.title', "设备监控"), localize('turbofile.release172.monitor', "底部新增轻量设备监控，跟随当前面板显示 CPU、内存及当前目录所在磁盘的已用和总容量。")),
			change('fix', localize('turbofile.release172.layout.title', "布局跳动"), localize('turbofile.release172.layout', "统一左侧栏宽度和设备图标，修复设备及日志页底部留白、监控数字变化导致布局跳动等问题。")),
			change('improvement', localize('turbofile.release172.readability.title', "浅色模式"), localize('turbofile.release172.readability', "改善浅色模式文字和图标的可读性，设备列表充分利用可用高度，恢复默认标签页名称。")),
			change('improvement', localize('turbofile.release172.installer.title', "桌面快捷方式"), localize('turbofile.release172.installer', "安装器默认勾选创建桌面快捷方式。")),
			change('improvement', localize('turbofile.release172.updater.title', "更新提醒"), localize('turbofile.release172.updater', "帮助右侧改用更新图标，悬停可查看目标版本和更新摘要；更新日志从本版本开始记录。")),
			change('improvement', localize('turbofile.release172.source.title', "发布入口"), localize('turbofile.release172.source', "GitHub 和 Gitee 统一公开源码与安装包的发布入口。"))
		]
	}
];

/** Render feed content as bounded plain text, never as executable HTML or command links. */
export function summarizeTurboFileReleaseNotes(notes: string | undefined, maxLines = 7): string {
	return (notes ?? '').slice(0, 12000).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').split(/\r?\n/)
		.map(line => line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s*[-*+]\s+/, '• ').trim())
		.filter(line => line && !/^\s*(?:SHA-?256|安装包|https?:\/\/|```)/i.test(line))
		.slice(0, maxLines).map(line => line.length > 240 ? `${line.slice(0, 240)}…` : line).join('\n');
}

export function getTurboFileReleaseHistory(): string {
	return turboFileReleaseNotes.map(release => `${release.version} · ${release.date}\n${release.changes.map(change => `• ${change.text}`).join('\n')}`).join('\n\n');
}
