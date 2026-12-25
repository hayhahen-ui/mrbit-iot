CC ?= cc
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O2 -g -I../include

PURE_SRC = ../src/json_lite.c ../src/ws_proto.c ../src/app_protocol.c ../src/ui_model.c
TESTS = test_ws_proto test_json_lite test_app_protocol test_ui_model test_board_pins

.PHONY: all test clean

all: $(TESTS)

test_ws_proto: test_ws_proto.c $(PURE_SRC) harness.h
	$(CC) $(CFLAGS) -o $@ test_ws_proto.c $(PURE_SRC)

test_json_lite: test_json_lite.c ../src/json_lite.c harness.h
	$(CC) $(CFLAGS) -o $@ test_json_lite.c ../src/json_lite.c

test_app_protocol: test_app_protocol.c $(PURE_SRC) harness.h
	$(CC) $(CFLAGS) -o $@ test_app_protocol.c $(PURE_SRC)

test_ui_model: test_ui_model.c ../src/ui_model.c harness.h
	$(CC) $(CFLAGS) -o $@ test_ui_model.c ../src/ui_model.c

test_board_pins: test_board_pins.c ../include/board_es3c28p.h harness.h
	$(CC) $(CFLAGS) -o $@ test_board_pins.c

test: $(TESTS)
	@set -e; for t in $(TESTS); do ./$$t; done

clean:
	rm -f $(TESTS)
