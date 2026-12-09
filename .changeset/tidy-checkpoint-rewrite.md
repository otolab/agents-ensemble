---
"@agents-ensemble/core": patch
"@agents-ensemble/cli": patch
"@agents-ensemble/operator-agent": patch
---

Compaction の各段に出力目標を伝え、目標を超えた場合は直前の結果を踏まえて再生成します。再生成が目標に届かない場合も、最後の採用可能な候補と先行段を不完全 checkpoint に残し、回復を案内します。試行ごとの計測値・計測元と採用候補をログに表示します。
