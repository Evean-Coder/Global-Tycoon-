# 环球大亨 v54 声音与验收

背景音乐《环球航程》使用 Sound 生成的原创纯音乐。原始录音约 60 秒，循环处做短交叉淡化，游戏内使用 voyage.mp3。音乐、音效默认开启，音量分别为 24% 和 48%。首次点击、触摸或按键后启用，切换到后台时暂停，返回后继续。浏览器不允许保存偏好时仅本次会话有效。打开声音设置不会暂停联机倒计时。

## 音效来源

Kenney 官网两个素材包均标注 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。保留原文件名，转为单声道 24 kHz WAV 并调整峰值。许可只适用于下列音效。

- [Casino Audio](https://kenney.nl/assets/casino-audio) 的 dice-throw-1 用于掷骰，chip-lay-1 用于棋子移动，chips-stack-2 用于现金增加，card-slide-4 用于现金减少。
- [Interface Sounds](https://kenney.nl/assets/interface-sounds) 的 click_002 用于操作按钮，glass_002 用于轮到本人掷骰，confirmation_001 用于对局结算。

8 个音频文件共 848236 字节，随游戏同源托管。音频按需加载，播放失败不阻塞游戏。音乐和音效可以在右上角分别调整或全部静音。

## 验收

本地 Chromium 执行 audio、cache、flow、phone-dialogs、piece-speed、phone-aspect 六个测试文件，9 项通过，0 项失败，包含 504 种手机布局。模拟 568×320 快速模式，实际掷出 7、移动 7 步、支付罚款、解散结算，观察到相应播放。试听过导出音效和音乐循环接缝。ESLint 检查通过。没有测试实体手机或执行全部测试集。
