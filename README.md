# NOVSKY-VOICE-LAB

个人音色采集实验室（私有仓库）。第一阶段：手机录音、试听、重录、删除、IndexedDB 本地保存、WAV 单条/批量导出。

- 录音只保存在设备本地，不上传云端，不提交到本仓库。
- 本阶段不做音色训练和语音合成。

## 拼音统计口径（Phase 2.1）
- 声母 21 个 + 零声母（∅），共 22 类。
- 韵母 35 个：a o e i u ü / ai ei ui ao ou iu ie üe er / an en in un ün ang eng ing ong / ia iao ian iang iong ua uo uai uan uang üan。
- 声调 5 类：一至四声 + 轻声；无调拼音记为未知（0），不默认轻声。
- 合法音节白名单由声韵组合规则生成并经测试清单核验；句库覆盖、已录音覆盖、合格录音覆盖分开显示。
