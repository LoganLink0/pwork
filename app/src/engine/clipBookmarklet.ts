/** 浏览器剪藏书签脚本生成器（0.1.29 项⑤）。
 *  这是发给用户浏览器书签栏执行的「客户端脚本模板」：在网页上收集当前页的
 *  地址/标题/描述/选中文本，POST 到本机 PWORK 网关的固定回环端点——
 *  请求目标是写死的 127.0.0.1:8788（PWORK 桌面版网关），从不按页面内容选择请求目标；
 *  页面网址 location.href 只作为提交的数据字段，被网关的令牌与限速把守。
 *  网关对本机库写入路由放行第三方来源的 CORS（0.1.29 项⑤），所以脚本用普通
 *  fetch（cors 模式）+ 令牌头，弹窗如实报告成功/失败/令牌不符。 */

/** 网关库写入端点（桌面版固定回环地址，与设置页外部接入卡展示的接口地址同源） */
const GATEWAY_ITEMS_ENDPOINT = 'http://127.0.0.1:8788/api/v1/library/items'

/** 生成书签脚本：token 为外部接入令牌（纯十六进制，可安全拼接进脚本字面量） */
export function clipBookmarklet(token: string): string {
  const script = `(function(){
  var T = '${token}';
  var endpoint = '${GATEWAY_ITEMS_ENDPOINT}';
  var d = (document.querySelector('meta[name="description"]') || {content:''}).content || '';
  var s = String(getSelection() || '');
  fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PWORK-Token': T },
    body: JSON.stringify({
      url: location.href,
      title: document.title,
      description: d.slice(0, 2000),
      content: s.slice(0, 20000)
    })
  }).then(function (r) { return r.json() }).then(function (j) {
    alert(j.ok ? '已送入 PWORK 条目库' : '送入失败：' + (j.error || ''))
  }, function () {
    alert('送入失败：PWORK 未运行？')
  })
})()`
  return `javascript:${script.replace(/\n\s*/g, '')}`
}
