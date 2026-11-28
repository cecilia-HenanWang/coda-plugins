// 占位：lib/store.mjs 的磁盘读写。由 B1 按 .dickda/tasks/PLAN_5L.md 的 L3 换成真正的测试，这里列的是 L3 锁定的结果与对应的 L1 不变式。
// 占位没清掉之前 .dickda/verifiers/memory-code.sh 不放行：memory 的测试里不许留 todo 或 skip。
import test from 'node:test';

test.todo('文件长度恒为 n·600 / n·568，每条以 \\n 结尾');
test.todo('186 个汉字加出处 [docs/x.md] 原样读回');
test.todo('残尾自愈（含截在多字节字符中间的残尾）：读忽略，下一次追加截掉并拿到正确的 id；树层残尾同理');
test.todo('I3：320 宽文件、编号错位、行尾被删空格 → store_corrupt，且文件逐字节未变');
test.todo('I5：仓外符号链接、悬空符号链接、LOG.txt / TREE 为符号链接、6 种非法 memoryDir 都被拒绝；仓内符号链接可用');
test.todo('I6：只读函数前后记忆目录逐字节不变，目录不存在时不创建');
test.todo('I7：无凭证或凭证已作废时调用写函数即抛');
test.todo('I9：建树只在条数恰为 lo/size 时追加；丢弃逐层截断并返回被丢弃的块；LOG.txt 不变');
test.todo('config 覆盖 WAKE_LINES / ENTRY_CHARS / PART_* 生效，且优先于设置');
