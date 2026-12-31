# Android 本机真机测试（私有，不公开仓库）
1. 把测试包 zip 解压到手机任意文件夹。
2. 用任意静态服务器 App（如 Simple HTTP Server）指向该文件夹，端口 8080；或 Termux 里 `python -m http.server 8080`。
3. Chrome 打开 http://127.0.0.1:8080/ （localhost 为安全上下文，麦克风可用）。
4. 逐项测：授权、录音、停止、试听、刷新恢复、切后台、单条/批量导出、离线重开。
5. 记录设备型号、系统、浏览器版本与每项 PASS/FAIL。
