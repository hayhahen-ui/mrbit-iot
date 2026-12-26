#include "protocol.h"
#include "pcm_proc.h"
#include "ws_frame.h"
#include <cassert>
#include <iostream>

// stdin carries gateway messages. stdout carries masked frames as hex, or event names.
void emit(const std::string& data, uint8_t op = wsframe::kText) {
  auto bytes = wsframe::encodeClientFrame(op, reinterpret_cast<const uint8_t*>(data.data()),
                                          data.size(), 0x12345678);
  for (unsigned char c : bytes) std::printf("%02x", c);
  std::cout << std::endl;
}

int main() {
  proto::VoiceTurn turn;
  emit(turn.hello("ko"));
  std::string line;
  int16_t storage[1024], input[pcm::kFrameSamples] = {}, output[pcm::kFrameSamples];
  pcm::Ring ring(storage, 1024);
  struct Mic {
    pcm::Ring& samples;
    size_t micQueued() const { return samples.available(); }
    size_t micRead(int16_t* data, size_t n) { return samples.read(data, n); }
  } mic{ring};
  while (std::getline(std::cin, line)) {
    if (line == "forward" || line == "reverse") {
      emit(turn.start(line == "reverse", "ko"));
      ring.write(input, 1);  // Simulate a leftover sample from the last turn.
      ring.reset();
      for (auto& sample : input) sample = line == "forward" ? 257 : 514;
      ring.write(input, pcm::kFrameSamples);
      ring.write(input, 1);
      uint32_t sent = 0;
      int resets = 0;
      auto send = [](const uint8_t* data, size_t n) {
        emit(std::string(reinterpret_cast<const char*>(data), n), wsframe::kBinary);
        return true;
      };
      auto feed = [&]() { ++resets; };
      assert(pcm::sendFrames(mic, sent, turn.maxFrames, false, send, feed));
      assert(sent == 1 && ring.available() == 1);
      assert(pcm::sendFrames(mic, sent, turn.maxFrames, true, send, feed));
      assert(sent == 2 && resets == 2 && ring.empty());
      emit(turn.stop(sent));
    } else if (line == "abort") {
      emit(turn.abort());
    } else if (line == "receive") {
      wsframe::ServerFrameParser parser;
      while (!parser.headerReady()) {
        uint8_t byte;
        std::cin.read(reinterpret_cast<char*>(&byte), 1);
        assert(std::cin && parser.feed(&byte, 1) == 1 && !parser.error());
      }
      if (parser.opcode() == wsframe::kText) {
        assert(parser.payloadRemaining() <= wsframe::kMaxTextPayload);
        std::string json(parser.payloadRemaining(), ' ');
        std::cin.read(&json[0], json.size());
        const char* events[] = {"ignore", "hello", "stt", "translation", "play", "stop", "skip", "error"};
        std::cout << events[static_cast<int>(turn.receive(json))] << std::endl;
        continue;
      }
      assert(parser.opcode() == wsframe::kBinary && parser.payloadRemaining() == sizeof(input));
      std::cin.read(reinterpret_cast<char*>(input), sizeof(input));
      ring.reset();
      ring.write(input, pcm::kFrameSamples);
      assert(ring.read(output, pcm::kFrameSamples) == pcm::kFrameSamples);
      for (size_t i = 0; i < pcm::kFrameSamples; ++i) assert(input[i] == output[i]);
      std::cout << "pcm" << std::endl;
    }
  }
}
