#include "link_policy.h"
#include "ws_protocol.h"
#include "ws_frame.h"
#include "protocol.h"
#include <cassert>

int main() {
  using namespace wsproto;
  for (int code : {400, 401, 403, 404, 426}) assert(upgradeFailure(code) == Failure::Fatal);
  for (int code : {408, 425, 429, 500, 503}) assert(upgradeFailure(code) == Failure::Retryable);
  Link invalid;
  assert(!invalid.acknowledge() && !invalid.begin() && !invalid.ready());
  Link premature;
  assert(premature.begin() && premature.tlsVerified() && premature.upgraded());
  assert(!premature.acknowledge() && !premature.connected());
  Link link;
  assert(link.begin() && link.tlsVerified() && link.upgraded());
  assert(!link.ready() && link.sendHello() && !link.ready() && link.acknowledge() && link.ready());
  link.fail(Failure::Retryable);
  assert(!link.connected() && link.begin());
  link.fail(Failure::Fatal);
  assert(!link.begin());
  auto c = link.counts;
  assert(c.attempts == 2 && c.tls == 1 && c.upgraded == 1 && c.hello == 1 && c.ready == 1);
  assert(c.fatal == 1 && c.retryable == 1);
  proto::VoiceTurn turn;
  assert(turn.abort().empty() && turn.start(false, "ko").empty());
  ReconnectBackoff b;
  b.init(100, 600, 1000);
  for (unsigned i = 0; i < 10; ++i) {
    b.onAttemptStart(10);
    b.onConnectFail();
    b.schedule(1000, 42);
    assert(b.currentMs <= 600 && !b.canAttempt(1000 + b.currentMs / 2 - 1));
    assert(b.canAttempt(1000 + b.currentMs - 42));
    b.schedule(1000, 0);
    assert(!b.canAttempt(1000 + b.currentMs - 42));
  }
  TextQueue<2, 5> q;
  std::string a = "abc", d = "de", extra = "z", out;
  assert(q.push(a) && q.push(d) && !q.push(extra));
  assert(q.pop(out) && out == "abc");
  a = "1234";
  assert(!q.push(a) && q.push(extra));
  assert(q.pop(out) && out == "de");
  assert(q.pop(out) && out == "z" && !q.pop(out));
  wsframe::ServerFrameParser parser;
  const uint8_t large[] = {0x82, 127, 0, 0, 0, 0, 0, 1, 0, 1};
  parser.feed(large, sizeof large);
  assert(parser.error());
  WsUrl url;
  assert(!parseWssUrl("wss://host/ws?token=x", url));
  assert(!parseWssUrl("wss://user@host/ws", url));
  puts("link policy OK");
}
