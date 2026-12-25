#pragma once
#include <stddef.h>
#include <stdint.h>

/* JSON tối giản cho thông điệp phẳng của gateway (khoá ở cấp ngoài cùng).
 * Không cấp phát bộ nhớ; thuần C, test trên host. */

/* Trả 1 nếu có khoá và giá trị là chuỗi; 0 nếu không có/sai kiểu. Chuỗi được unescape (\" \\ \/ \n \r \t \uXXXX). */
int json_get_string(const char *json, const char *key, char *out, size_t cap);
int json_get_int(const char *json, const char *key, long *out);
int json_get_bool(const char *json, const char *key, int *out);

/* Escape chuỗi thành nội dung JSON (không thêm dấu nháy). Trả độ dài cần thiết (không tính '\0'); cắt cụt nếu vượt cap. */
size_t json_escape(const char *in, char *out, size_t cap);
