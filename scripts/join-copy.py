#!/usr/bin/env python3
"""把 export-pm-data.sql 中的多行 \\copy 压成单行（psql 元命令限制）。"""
import re
import sys

SRC = sys.argv[1] if len(sys.argv) > 1 else 'scripts/export-pm-data.sql'
DST = sys.argv[2] if len(sys.argv) > 2 else SRC.replace('.sql', '-one-line.sql')

try:
    with open(SRC, encoding='utf-8') as f:
        lines = f.read().split('\n')
except OSError as exc:
    sys.exit(f'[join-copy] 读源文件失败: {exc}')

out: list[str] = []
i = 0
while i < len(lines):
    line = lines[i]
    if line.startswith('\\copy '):
        parts = [line]
        # 已完整（单行即以 WITH CSV HEADER 结尾）→ 直接输出，防吞并下一条语句
        if not line.rstrip().endswith('WITH CSV HEADER'):
            # 吞到语句末尾：以 WITH CSV HEADER 结尾的行
            while i + 1 < len(lines):
                i += 1
                parts.append(lines[i].strip())
                if lines[i].rstrip().endswith('WITH CSV HEADER'):
                    break
        out.append(re.sub(r'\s+', ' ', ' '.join(parts)))
    else:
        out.append(line)
    i += 1

try:
    with open(DST, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(out))
except OSError as exc:
    sys.exit(f'[join-copy] 写目标文件失败: {exc}')

count = sum(1 for x in out if x.startswith('\\copy'))
print(f'joined -> {DST}, {count} copy stmts')
