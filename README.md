# HungerG Singularity

基于 Three.js 的实时 3D 黑洞模拟器，包含引力光线步进、吸积盘、多普勒增亮、引力透镜、18,000 个轨道粒子、Bloom 与 ACES 色调映射。

## 本地运行

直接用现代浏览器打开 `index.html`，点击启动页的 **Start Preview** 按钮进入模拟器；同一标签页会话内刷新会直接进入预览。也可以运行：

```bash
python3 -m http.server 8000
```

然后访问 `http://localhost:8000`。首次加载需要联网获取 Three.js CDN 资源。

## 交互

- 鼠标拖动旋转，滚轮缩放
- 调节吸积盘亮度、温度、引力、粒子、时间流速与曝光
- 切换琥珀、冰蓝、星云光谱
- 支持自动巡航、暂停、沉浸模式、全屏与 PNG 截图
- 快捷键：`Space` 暂停，`R` 重置视角，`H` 沉浸模式，`F` 全屏

## GitHub Pages

推送到 `main` 分支后，工作流会自动将静态站点部署到 GitHub Pages。

访问地址：https://rodert.github.io/hungerg-singularity/

首次部署前，请在仓库 `Settings → Pages → Build and deployment → Source` 中将发布源选择为 `GitHub Actions`。
