#!/usr/bin/env python3
"""生成 test/plugins/memory/fixtures/cover-golden.json：上游 OptMem 的 cover 实际跑出来的黄金表。

上游基准：https://github.com/VictorTaelin/OptMem 提交 1fb164cf39028047781f72ac3bb1e5a691c1dcb0 的 memo 脚本。
这里不改写算法：把上游文件里的 _cover 与 cover 两个函数定义原样取出来执行（按 SHA-256 核对文件，一个字节都不能差）。
上游仓库在这个提交没有许可证文件，所以它的代码不存进本仓库，每次按提交号现取。

  python3 -I .dickda/verifiers/gen-cover-golden.py                 下载上游 memo，生成并写入黄金表
  python3 -I .dickda/verifiers/gen-cover-golden.py --check         重新生成，与仓库里的黄金表逐字节比较（不写文件）
  python3 -I .dickda/verifiers/gen-cover-golden.py --memo <路径>    用本地已有的上游 memo（同样核对 SHA-256），可与 --check 同用

T 的取值：0–3000 的每个整数；2 的幂及其 ±1（2^0 … 2^53，落在 [0, 2^53 - 1] 内的）；300 个由固定种子的 splitmix64
生成、此前没出现过的 1 … 10^7 的整数。budget 取 8、16、96、1000。

黄金表的格式（一行一项，便于 git diff）：cases 的每一项是 [T, budget, runs]。runs 把块序列按从旧到新的顺序做游程编码，
每一段是 [e, n]：连续 n 个大小为 2^e 的块。块彼此相邻、从 0 铺到 T，所以由 runs 可以逐块还原 [lo, hi)：
lo 从 0 起，每块 hi = lo + 2^e，下一块的 lo 是上一块的 hi。

生成时顺带核对 PLAN_5L.md 的不变式 I4（铺满、相邻、对齐、朝现在单调不增、块数），任何一条不成立就报错退出。
只用标准库；用 -I 运行，不受当前目录与环境变量里的模块影响。
"""

import argparse
import ast
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

REPO = "VictorTaelin/OptMem"
COMMIT = "1fb164cf39028047781f72ac3bb1e5a691c1dcb0"
FILE = "memo"
SHA256 = "3dc120d01be3115ef6267eab4103e7909fc830d6227b549f20991ba999ee9ffb"
URL = "https://raw.githubusercontent.com/%s/%s/%s" % (REPO, COMMIT, FILE)

BUDGETS = [8, 16, 96, 1000]
DENSE_MAX = 3000            # 0 … 3000 逐个取
SAFE_MAX = 2 ** 53 - 1      # JavaScript 的 Number.MAX_SAFE_INTEGER
RANDOM_COUNT, RANDOM_MAX, SEED = 300, 10 ** 7, 20260730
ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "test" / "plugins" / "memory" / "fixtures" / "cover-golden.json"


def upstream_source(path):
    data = Path(path).read_bytes() if path else urllib.request.urlopen(URL, timeout=60).read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256:
        sys.exit("上游 memo 的 SHA-256 不对：应为 %s，实际 %s" % (SHA256, digest))
    return data.decode("utf-8")


def upstream_cover(source):
    """上游的 cover：只取 _cover 与 cover 两个顶层函数定义，原样编译执行。"""
    tree = ast.parse(source)
    wanted = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in ("_cover", "cover")]
    if sorted(node.name for node in wanted) != ["_cover", "cover"]:
        sys.exit("上游 memo 里找不到 _cover 与 cover")
    scope = {}
    exec(compile(ast.Module(body=wanted, type_ignores=[]), FILE, "exec"), scope)
    return scope["cover"]


def splitmix64(seed):
    mask, state = (1 << 64) - 1, seed
    while True:
        state = (state + 0x9E3779B97F4A7C15) & mask
        z = state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & mask
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & mask
        yield z ^ (z >> 31)


def sample_points():
    points = set(range(DENSE_MAX + 1))
    for k in range(54):
        points.update(t for t in (2 ** k - 1, 2 ** k, 2 ** k + 1) if 0 <= t <= SAFE_MAX)
    added, stream = 0, splitmix64(SEED)
    while added < RANDOM_COUNT:
        t = 1 + next(stream) % RANDOM_MAX
        if t not in points:
            points.add(t)
            added += 1
    return sorted(points)


def encode(T, budget, blocks):
    """核对 I4，再把块序列编码成游程。"""
    where = "cover(%d, %d)" % (T, budget)
    expect, runs = 0, []
    for lo, hi in blocks:
        size = hi - lo
        assert lo == expect, "%s：块不相邻，%d 之后是 %d" % (where, expect, lo)
        assert size >= 1 and size & (size - 1) == 0 and lo % size == 0, "%s：[%d, %d) 不是对齐的 2 的幂" % (where, lo, hi)
        e = size.bit_length() - 1
        if runs and runs[-1][0] == e:
            runs[-1][1] += 1
        else:
            assert not runs or runs[-1][0] > e, "%s：块大小朝现在变大了" % where
            runs.append([e, 1])
        expect = hi
    assert expect == T, "%s：铺到 %d，不是 %d" % (where, expect, T)
    ones = bin(T).count("1")
    assert len(blocks) == (ones if ones > budget else min(T, budget)), "%s：%d 块，不合 I4 的块数" % (where, len(blocks))
    return runs


def render(cover):
    points = sample_points()
    assert len(cover(511, 8)) == 9, "cover(511, 8) 应为 9 块"
    lines = []
    for T in points:
        for budget in BUDGETS:
            lines.append(json.dumps([T, budget, encode(T, budget, cover(T, budget))], separators=(",", ":")))
    head = {
        "about": "上游 OptMem 的 cover(T, budget) 实际跑出来的黄金表；由 .dickda/verifiers/gen-cover-golden.py 生成，不要手工修改",
        "upstream": {"repo": REPO, "commit": COMMIT, "file": FILE, "sha256": SHA256},
        "points": "T 取 0–%d 的每个整数、2 的幂及其 ±1（至 2^53 - 1）、%d 个种子为 %d 的 splitmix64 随机数（1–10^%d）；共 %d 个"
                  % (DENSE_MAX, RANDOM_COUNT, SEED, len(str(RANDOM_MAX)) - 1, len(points)),
        "budgets": BUDGETS,
        "format": "cases 的每一项是 [T, budget, runs]；runs 从旧到新，每段 [e, n] 表示连续 n 个大小为 2^e 的块；"
                  "块从 0 起首尾相接铺到 T",
    }
    body = json.dumps(head, ensure_ascii=False, indent=2)
    return len(lines), body[:-2] + ',\n  "cases": [\n' + ",\n".join(lines) + "\n  ]\n}\n"


def main():
    parser = argparse.ArgumentParser(description="生成或核对 cover 的黄金表")
    parser.add_argument("--memo", help="本地的上游 memo 文件；不给就按提交号下载")
    parser.add_argument("--check", action="store_true", help="只比较，不写文件")
    args = parser.parse_args()
    count, text = render(upstream_cover(upstream_source(args.memo)))
    if args.check:
        if not GOLDEN.exists() or GOLDEN.read_text(encoding="utf-8") != text:
            sys.exit("%s 与上游重新跑出来的结果不一致" % GOLDEN.relative_to(ROOT))
        print("%s（%d 项）与上游 %s 的 cover 重新跑出来的结果逐字节一致" % (GOLDEN.relative_to(ROOT), count, COMMIT[:12]))
        return
    GOLDEN.parent.mkdir(parents=True, exist_ok=True)
    GOLDEN.write_text(text, encoding="utf-8")
    print("已写入 %s：%d 项，%d 字节" % (GOLDEN.relative_to(ROOT), count, len(text.encode("utf-8"))))


if __name__ == "__main__":
    main()
