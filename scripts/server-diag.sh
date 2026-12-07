# ТОЛЬКО ЧТЕНИЕ. Диагностика отправки заказов: логи сайта, связь с Telegram, poller.
# Секреты в вывод не попадают (токены бота маскируются, из .env читаются только нужные поля).
APP=/var/www/platforma-next-v2
ENVF=$APP/.env.local
mask() { sed -E 's#bot[0-9]+:[A-Za-z0-9_-]+#bot***#g; s#(key=|token=|KEY=|Bearer )[A-Za-z0-9._-]+#\1***#gI'; }
envv() { grep -E "^$1=" $ENVF | head -1 | cut -d= -f2- | sed -E 's/^["'"'"']|["'"'"']$//g'; }

main() {
echo "== date/uptime"; date; uptime
echo "== pm2"; pm2 status 2>&1 | cut -c1-140
echo "== деплой: последний коммит на сервере"; git -C $APP log --oneline -3 2>&1 | cut -c1-120
echo "== platforma error.log: последние ошибки про заказ/Telegram/сеть"
grep -hiE "ORDER|TG |telegram|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|tg_delivery|relay|502" ~/.pm2/logs/platforma-error.log 2>/dev/null | tail -30 | cut -c1-300 | mask
echo "== platforma out.log: строки [ORDER]/[PLATFORMA]"
grep -hE "\[ORDER\]|\[PLATFORMA\]|\[CHECKOUT\]" ~/.pm2/logs/platforma-out.log 2>/dev/null | tail -20 | cut -c1-300 | mask
echo "== последние 15 строк error.log целиком"; tail -15 ~/.pm2/logs/platforma-error.log 2>/dev/null | cut -c1-300 | mask

echo "== слушающие порты node"; ss -ltnp 2>/dev/null | grep -i node | awk '{print $4}' | head -5
PORT=$(ss -ltnp 2>/dev/null | grep -i node | grep -oE ':[0-9]+ ' | head -1 | tr -d ': ')
PORT=${PORT:-3000}
echo "== /api/admin/health через localhost:$PORT (статус Telegram и KV, токенов в ответе нет)"
curl -s -m 30 "http://127.0.0.1:$PORT/api/admin/health?key=$(envv ADMIN_KEY)" | cut -c1-900 | mask; echo

echo "== прямой доступ VDS -> api.telegram.org (ожидаемо может не работать)"
curl -s -o /dev/null -m 10 -w "direct http=%{http_code} t=%{time_total}s\n" https://api.telegram.org/ 2>&1 | head -2
B=$(envv TG_API_BASE | sed 's#/*$##'); B=${B:-https://api.telegram.org}
RK=$(envv TG_RELAY_KEY)
echo "== ретранслятор: host=$(echo $B | sed -E 's#https?://([^/]+).*#\1#')"
curl -s -o /dev/null -m 15 -w "relay root http=%{http_code} t=%{time_total}s\n" "$B/" 2>&1 | head -2
echo "== getMe через ретранслятор (только ok/описание)"
curl -s -m 20 -H "x-relay-key: $RK" "$B/bot$(envv TG_TOKEN)/getMe" | sed -E 's/"(id|username|first_name)":[^,}]*,?//g' | cut -c1-200 | mask; echo
echo "== getMe второго бота"
curl -s -m 20 -H "x-relay-key: $RK" "$B/bot$(envv TG_TOKEN_2)/getMe" | sed -E 's/"(id|username|first_name)":[^,}]*,?//g' | cut -c1-200 | mask; echo

echo "== tg-poller"; pm2 describe tg-poller 2>&1 | grep -E "status|restarts|uptime" | head -4
tail -15 ~/.pm2/logs/tg-poller-error.log 2>/dev/null | cut -c1-250 | mask
tail -8 ~/.pm2/logs/tg-poller-out.log 2>/dev/null | cut -c1-250 | mask
echo "== память/диск"; free -m | sed -n 2p; df -h / | tail -1
}
# вывод чистим от битых байтов/NUL и ограничиваем размер: иначе GitHub API отдаёт "Server Error" при сохранении лога
main 2>&1 | iconv -c -f UTF-8 -t UTF-8 | tr -d '\000' | head -c 40000
