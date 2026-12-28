# ViewCraft 视图工坊 —— 项目状态备忘（供后续会话快速恢复上下文）

更新：2026-12-28。本文件是"压缩记忆"：新会话先读这里 + README.md，再动代码。

## 0. 用户与偏好
- 用户：中国学生，学工程制图；中文交流；偏好"直接动手做"，反感大量人工校对；
- 网络：校园网（10.180.0.0/15），对 github.com 阵发性阻断；github.io 一般可达；
  PowerShell 5 对外部 HTTPS 常 TLS 失败 → 下载/验证一律用捆绑 node 的 fetch；
- GitHub 账号：asheng01-dot；公网仓库/站点：https://asheng01-dot.github.io/asheng/
- 捆绑 node：`C:\Users\Admin（无密码）\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`
  （系统 PATH 无 node/pnpm；测试用 `& $node test\xxx.test.js` 逐文件跑，`node --test` 会因沙箱命名管道 EPERM 失败）

## 1. 运行与部署
- 本地：`node serve.mjs`（viewcraft 目录，端口 8642，监听 0.0.0.0）。**后台进程，电脑重启即死**，
  用户报 127.0.0.1 拒绝连接 = 重拉即可。曾提议做登录自启计划任务，用户未答复。
- 公网：GitHub Pages。更新 = 仓库页 Add file → Upload files → 拖 `deploy/` 里 4 样（index.html、README.md、src、vendor）→ Commit。
  验收工具：`node tools/verify-deploy.mjs`（逐文件 SHA256 比对 github.io 与 deploy）。
- **待办：最近一次圆检测修复（剥环+线厚放宽）后 deploy 已重打但用户尚未重新上传公网。**

## 2. 功能清单（均已交付）
1. 阶段1 搭积木→三视图：长方体并集（0.5 网格，DN=20 格=10 单位），GB 第一角三视图实时生成
   （粗实线/虚线/对齐参考线/45°线），导出 SVG 图纸 / DXF(R12 双图层) / STL(二进制)。
2. 阶段2 画三视图→三维：底图上传（每视图独立缩放/平移/透明度）+ 涂/擦/挖/补；
   视觉外壳重建（蒙版交集）+ 挖补雕刻；未涂视图绿色推导线 + ✓采纳；矛盾格标红；
   一键转积木（贪心箱覆盖）进编辑器。
3. 阶段3 线级自动识别 🪄：实线/虚线/闭合区域提取 → 「孔/挖近半/挖远半」假设搜索，
   图线级完全匹配（含虚线±1 容差）做裁判 → 通孔/盲凹槽/桥洞零校对还原；
   曲线检测（三证据：未覆盖占比/短弦占比/圆检测）→ 曲面视图降级「仅剪影」黄徽章；
   圆检测（中心线剔除+剥环迭代+重取最大连通块）→ ⭘ 徽章 → 一键转圆柱基元。
4. 剖切工作台（两个页签共用）：⊥长/高/深剖切面，点图或滑杆定位，⇄翻向；
   剖视图（45°剖面线）+ 断面图 + A-A 剖切符号；三维=保留半边+橙色切面+整体幽灵。
5. 曲面 v1：圆柱/圆孔基元（三轴向、半径 0.5 步进、加料/打孔）；三视图解析真圆/真切线
   （通孔口实线圆、被盖孔虚线圆、孔壁虚线；足迹内阶梯线抑制）。示例「轴承座」。

## 3. 架构（src/）
- core/model.js：体素化、surfaceFaces、**evalSolid(boxes, cyls)**、cylVoxels、GRID=2、MAX_CELLS=32、DN 在 reconstruct.js=20
- core/projection.js：VIEW_DEFS(front/top/left + right/bottom/back 扩展，uSign/vSign/wSign)、
  depthMaps()（D/L/gapFaces）、computeViewLines、viewCellOf、cellsOutline
- core/reconstruct.js：视觉外壳 + carve、over/under（under=未涂视图的自动推导）、boxesFromVoxels、rayCells
- core/interpret.js：matchScore（图线级裁判，虚线±1 容差，silOk 比蒙版不比泛洪剪影）、
  interpret（每轮评估全部假设只取最优——曾有 bestTrial.sc.score 笔误教训）、viewSegsToCanvas(dn 参数!)
- core/lines.js：extractView（笔画聚簇→虚线链→区域→剪影中心像素判定→curveRatio/shortRatio/hasCurves→circles 剥环）
- core/cylview.js：computeCylElements（圆/切线元素+可见性+足迹）、segInFootprints
- core/section.js、svgview.js（composeSheet 返回 layout、composeSectionSheet、剖切符号）、dxf.js、stl.js、vectorize.js(早期剪影管线,保留)
- scene.js（three.js：setVoxels/setGhostVoxels/setCutFace/setCylMode/snapCam）、drawmode.js、main.js（页签/剖切/圆柱 UI）

## 4. 坐标约定（血泪教训，改动前必读）
- 世界：x 长(右)、y 高(上)、z 深(前=+z)；体素 key "i,j,k"；1 单位=2 格=10mm(DXF/STL)。
- 视图格子坐标 (u,v) v 向上：front(u=i,v=j)、top(u=i,v=k)、left(u=k,v=j)；
  画布 row：front/left = DN-1-v，top = v；**viewSegsToCanvas 的 y = DN-1-j0-y（front/left）、k0+y（top），带 dn 参数**。
- 蒙版 masks 存视图坐标；extractView 输出画布坐标；测试合成线画有 OFF 偏移需 segm 换算。
- wSign<0 的视图（front/top）runs 的 firstHit=最后一个 run——曾因此出 bug。

## 5. 质量
- 73 个单元测试（test/*.test.js），全绿。往返验证法：已知实体→合成线画→提取→interpret→精确还原。
- 浏览器模块语法检查：.tmp-check/rewrite.mjs 改写裸导入后 node --check（用完删 .tmp-check）。
- 每次交付流程：测试 → 语法 → 服务器 200 → 重打 deploy → 提醒用户拖上传 → tools/verify-deploy.mjs 验收。

## 6. 已知边界（对用户已诚实声明）
- 表示 = 长方体 ∪ 圆柱 − 圆柱；**相贯线不画**；圆锥/球/斜轴/自由曲面不支持（主视图凹弧可用圆柱笔刷打孔近似）；
- 圆柱三维/STL 为体素阶梯（视图圆/切线是解析真线）；
- 剖切符号/尺寸文字不自动读（剖切手动点选）；底图需手动对齐；识别面向轴对齐线画+正圆；
- 半格错位靠中心像素判定缓解；整格错位靠矛盾格(红)提示用户对齐。

## 7. 下一步候选（用户未决）
- 用户重传 deploy（圆检测修复版）后复测轴承座题：🪄→⭘→搭积木补平面部分；
- 相贯线/圆锥 → opencascade.js 路线（重）；剖切符号模板识别；本地服务器登录自启；
- 拿 q8~q13 真题批量调识别参数（工作区 E:\dsh 根目录有 q*.png 与分析文件夹）。
