'use strict';

// Tự biên soạn nguyên bản (không chép SGK), cách ly chưa mở pilot cho trẻ em.
// Bám cấu trúc 16 chủ đề, 81 bài Toán lớp 3 (Tập 1: Bài 1–44, Tập 2: Bài 45–81).
const learningDataMath3 = (() => {
  const ISOLATION = Object.freeze({
    rights_status: 'unverified',
    publishable: false,
    pilot: false
  });

  const CURRICULUM_AREAS = Object.freeze([
    Object.freeze({ id: 'number-sense', title: 'Số và cấu tạo số', topics: Object.freeze([1, 8, 11, 16]), requiredTypes: Object.freeze(['place_value', 'place_value_4d', 'place_value_5d', 'compare_1000', 'compare_10000', 'compare_100000', 'round_10', 'round_100', 'round_1000', 'round_10000']) }),
    Object.freeze({ id: 'operations', title: 'Cộng, trừ, nhân, chia', topics: Object.freeze([1, 2, 4, 6, 7, 10, 12, 14, 16]), requiredTypes: Object.freeze(['add_1000', 'sub_1000', 'mul_2d_1d', 'div_2d_1d', 'mul_5d_1d', 'div_5d_1d', 'div_rem']) }),
    Object.freeze({ id: 'fractions', title: 'Phân số đơn vị', topics: Object.freeze([2, 16]), requiredTypes: Object.freeze(['fraction_of_number']) }),
    Object.freeze({ id: 'geometry', title: 'Hình phẳng và hình khối', topics: Object.freeze([3, 9, 16]), requiredTypes: Object.freeze(['midpoint', 'circle_radius_diameter', 'geometry_count', 'solid_count', 'rect_area', 'square_area']) }),
    Object.freeze({ id: 'measurement', title: 'Đo lường và thời gian', topics: Object.freeze([1, 5, 9, 13, 16]), requiredTypes: Object.freeze(['unit_mm', 'unit_gram', 'unit_ml', 'unit_temp', 'clock_read', 'time_elapsed']) }),
    Object.freeze({ id: 'word-problems', title: 'Toán có lời văn và nhiều bước', topics: Object.freeze([1, 4, 6, 10, 12, 13, 16]), requiredTypes: Object.freeze(['two_step_word', 'money_change']) }),
    Object.freeze({ id: 'data-probability', title: 'Số liệu và khả năng xảy ra', topics: Object.freeze([15, 16]), requiredTypes: Object.freeze(['stats_table', 'prob_event']) })
  ]);

  const TOPICS = Object.freeze([
    { id: 1, code: 'T1', book: 1, lessonStart: 1, lessonEnd: 8, title: 'Ôn tập và bổ sung', summary: 'Ôn các số đến 1 000, cộng trừ, tìm thành phần chưa biết, bảng nhân chia 2–5 và luyện tập chung.', keywords: ['ôn tập', 'số đến 1000', 'bảng nhân 3', 'bảng chia 3', 'bảng nhân 4', 'bảng chia 4', 'tìm số hạng', 'tìm số bị trừ'] },
    { id: 2, code: 'T2', book: 1, lessonStart: 9, lessonEnd: 15, title: 'Bảng nhân, bảng chia', summary: 'Làm quen bảng nhân và bảng chia 6, 7, 8, 9 cùng bài toán một phần mấy.', keywords: ['bảng nhân 6', 'bảng chia 6', 'bảng nhân 7', 'bảng chia 7', 'bảng nhân 8', 'bảng chia 8', 'bảng nhân 9', 'bảng chia 9', 'một phần mấy'] },
    { id: 3, code: 'T3', book: 1, lessonStart: 16, lessonEnd: 22, title: 'Làm quen với hình phẳng, hình khối', summary: 'Nhận biết điểm ở giữa, trung điểm, hình tròn, góc vuông, hình tam giác, tứ giác, hình chữ nhật, hình vuông, khối lập phương và khối hộp chữ nhật.', keywords: ['điểm ở giữa', 'trung điểm', 'hình tròn', 'góc vuông', 'hình tam giác', 'tứ giác', 'hình chữ nhật', 'hình vuông', 'khối lập phương', 'hình khối'] },
    { id: 4, code: 'T4', book: 1, lessonStart: 23, lessonEnd: 29, title: 'Phép nhân, phép chia trong phạm vi 100', summary: 'Nhân, chia số có hai chữ số với số có một chữ số, chia hết và chia có dư, gấp lên và giảm đi một số lần.', keywords: ['nhân phạm vi 100', 'chia hết', 'chia có dư', 'gấp một số lên', 'giảm một số đi', 'gấp mấy lần'] },
    { id: 5, code: 'T5', book: 1, lessonStart: 30, lessonEnd: 35, title: 'Một số đơn vị đo độ dài, khối lượng, dung tích, nhiệt độ', summary: 'Thực hành đo bằng mi-li-mét, gam, mi-li-lít, độ C và đọc cân, cốc đong, nhiệt kế.', keywords: ['mi-li-mét', 'mm', 'gam', 'g', 'mi-li-lít', 'ml', 'nhiệt độ', 'độ c', 'đơn vị đo'] },
    { id: 6, code: 'T6', book: 1, lessonStart: 36, lessonEnd: 40, title: 'Phép nhân, phép chia trong phạm vi 1000', summary: 'Nhân, chia số có ba chữ số cho số có một chữ số, tính giá trị biểu thức và bài toán hai bước.', keywords: ['phạm vi 1000', 'giá trị biểu thức', 'hai bước tính', 'nhân 3 chữ số', 'chia 3 chữ số'] },
    { id: 7, code: 'T7', book: 1, lessonStart: 41, lessonEnd: 44, title: 'Ôn tập học kì 1', summary: 'Hệ thống phép tính, hình học, đo lường và giải toán có lời văn cuối học kì 1.', keywords: ['ôn tập học kì 1', 'ôn tập kì 1', 'hk1'] },
    { id: 8, code: 'T8', book: 2, lessonStart: 45, lessonEnd: 49, title: 'Các số có bốn chữ số. Số 10 000', summary: 'Đọc, viết, so sánh số đến 10 000, làm tròn số theo quy tắc 5 và làm quen chữ số La Mã I–XX.', keywords: ['bốn chữ số', '10000', 'số la mã', 'la mã', 'làm tròn', 'so sánh số'] },
    { id: 9, code: 'T9', book: 2, lessonStart: 50, lessonEnd: 53, title: 'Chu vi, diện tích một số hình phẳng', summary: 'Tính chu vi hình tam giác, tứ giác, chữ nhật, vuông và làm quen đơn vị diện tích xăng-ti-mét vuông (cm²).', keywords: ['chu vi', 'diện tích', 'cm²', 'cm2', 'xăng-ti-mét vuông', 'hình chữ nhật', 'hình vuông'] },
    { id: 10, code: 'T10', book: 2, lessonStart: 54, lessonEnd: 58, title: 'Bốn phép tính trong phạm vi 10 000', summary: 'Cộng, trừ và nhân, chia với số có một chữ số trong phạm vi 10 000.', keywords: ['cộng phạm vi 10000', 'trừ phạm vi 10000', 'đặt tính cộng trừ'] },
    { id: 11, code: 'T11', book: 2, lessonStart: 59, lessonEnd: 62, title: 'Các số có năm chữ số. Số 100 000', summary: 'Đọc, viết, phân tích cấu tạo thập phân, so sánh và làm tròn số đến 100 000.', keywords: ['năm chữ số', '100000', 'làm tròn hàng nghìn', 'làm tròn hàng chục nghìn'] },
    { id: 12, code: 'T12', book: 2, lessonStart: 63, lessonEnd: 65, title: 'Phép cộng, phép trừ trong phạm vi 100 000', summary: 'Thực hiện phép cộng, phép trừ có nhớ trong phạm vi 100 000 và bài toán thực tế.', keywords: ['cộng phạm vi 100000', 'trừ phạm vi 100000'] },
    { id: 13, code: 'T13', book: 2, lessonStart: 66, lessonEnd: 69, title: 'Xem đồng hồ. Tháng – năm. Tiền Việt Nam', summary: 'Xem giờ chính xác đến từng phút, tính khoảng thời gian, lịch tháng – năm và tính tiền thừa với tiền Việt Nam.', keywords: ['đồng hồ', 'xem giờ', 'tháng năm', 'lịch', 'tiền việt nam', 'tiền thừa', 'mua bán'] },
    { id: 14, code: 'T14', book: 2, lessonStart: 70, lessonEnd: 72, title: 'Nhân và chia trong phạm vi 100 000', summary: 'Nhân, chia số có năm chữ số với số có một chữ số (kể cả có dư) và kiểm tra kết quả.', keywords: ['nhân 5 chữ số', 'chia 5 chữ số', 'nhân 4 chữ số', 'chia 4 chữ số'] },
    { id: 15, code: 'T15', book: 2, lessonStart: 73, lessonEnd: 75, title: 'Làm quen với yếu tố thống kê, xác suất', summary: 'Thu thập, sắp xếp số liệu vào bảng, đọc bảng số liệu và phân biệt chắc chắn, có thể, không thể.', keywords: ['thống kê', 'bảng số liệu', 'xác suất', 'chắc chắn', 'có thể', 'không thể'] },
    { id: 16, code: 'T16', book: 2, lessonStart: 76, lessonEnd: 81, title: 'Ôn tập cuối năm', summary: 'Tổng hợp toàn bộ số học, hình học, đo lường, thống kê và toán lời văn Toán lớp 3.', keywords: ['ôn tập cuối năm', 'tổng ôn', 'cuối năm'] }
  ].map(t => Object.freeze({ ...t, keywords: Object.freeze(t.keywords) })));

  // [number, topicId, title, objective, explanation, exPrompt, exSteps, exAnswer, keywords, practiceTypes]
  const RAW_LESSONS = [
    // T1: Bài 1–8 (Tập 1)
    [1, 1, 'Ôn tập các số đến 1 000', 'Đọc, viết, phân tích và so sánh các số có ba chữ số.', 'Mỗi số có ba chữ số gồm hàng trăm, hàng chục và hàng đơn vị. Khi so sánh, ta so từng hàng từ trái sang phải.', 'Phân tích số 437 và so sánh với 452.', '437 = 400 + 30 + 7; 452 = 400 + 50 + 2. Hàng trăm bằng nhau, hàng chục 3 < 5 nên 437 < 452.', '437 < 452', ['số đến 1000', 'hàng trăm', 'hàng chục', 'so sánh'], ['compare_1000', 'place_value']],
    [2, 1, 'Ôn tập phép cộng, phép trừ trong phạm vi 1 000', 'Tính nhẩm và đặt tính cộng, trừ có nhớ trong phạm vi 1 000.', 'Đặt các chữ số cùng hàng thẳng cột với nhau rồi tính từ hàng đơn vị sang hàng chục, hàng trăm.', 'Tính 268 + 145.', '8 + 5 = 13 viết 3 nhớ 1; 6 + 4 + 1 = 11 viết 1 nhớ 1; 2 + 1 + 1 = 4.', '413', ['phép cộng', 'phép trừ', 'phạm vi 1000'], ['add_1000', 'sub_1000']],
    [3, 1, 'Tìm thành phần trong phép cộng, phép trừ', 'Tìm số hạng, số bị trừ hoặc số trừ chưa biết.', 'Muốn tìm số hạng chưa biết, lấy tổng trừ số hạng đã biết. Muốn tìm số bị trừ, lấy hiệu cộng số trừ. Muốn tìm số trừ, lấy số bị trừ trừ hiệu.', 'Tìm x biết x + 24 = 61.', 'x = 61 − 24 = 37. Thử lại: 37 + 24 = 61 (đúng).', '37', ['tìm số hạng', 'số bị trừ', 'số trừ'], ['find_unknown_addsub']],
    [4, 1, 'Ôn tập bảng nhân 2; 5, bảng chia 2; 5', 'Thuộc nhanh bảng nhân và bảng chia 2, 5.', 'Nhân với 2 là cộng thêm 2 mỗi bước; nhân với 5 tận cùng là 0 hoặc 5. Phép chia là phép tính ngược của phép nhân.', 'Tính 5 × 6 và 30 : 5.', '5 × 6 = 30 nên 30 : 5 = 6.', '30 và 6', ['bảng nhân 2', 'bảng nhân 5', 'bảng chia 2', 'bảng chia 5'], ['mul_table_2_5', 'div_table_2_5']],
    [5, 1, 'Bảng nhân 3, bảng chia 3', 'Hiểu và thuộc bảng nhân 3, bảng chia 3 từ 3 × 1 đến 3 × 10.', 'Mỗi nhóm có 3 đồ vật; thêm một nhóm thì tổng tăng thêm 3. Bảng chia 3 tìm số nhóm hoặc số đồ vật trong mỗi nhóm.', '4 hộp có bao nhiêu bút nếu mỗi hộp có 3 bút? Chia 12 bút đều vào các hộp 3 bút được mấy hộp?', '3 × 4 = 12 bút; 12 : 3 = 4 hộp.', '12 và 4', ['bảng nhân 3', 'bảng chia 3', 'nhân 3', 'chia 3'], ['mul_table_3', 'div_table_3']],
    [6, 1, 'Bảng nhân 4, bảng chia 4', 'Thuộc và vận dụng bảng nhân 4, bảng chia 4.', 'Từ một phép nhân trong bảng 4 ta suy ra ngay phép chia tương ứng bằng cách lấy tích chia cho 4.', 'Có 28 quả cam xếp đều vào 4 túi. Mỗi túi có mấy quả?', '28 : 4 = 7 quả (vì 4 × 7 = 28).', '7 quả', ['bảng nhân 4', 'bảng chia 4'], ['mul_table_4', 'div_table_4']],
    [7, 1, 'Ôn tập hình học và đo lường', 'Nhận diện hình phẳng cơ bản, đoạn thẳng và đơn vị đo cm, dm, m, kg, l.', 'Kiểm tra đúng đơn vị đo trước khi cộng trừ số đo độ dài, khối lượng hoặc dung tích.', 'Sợi dây dài 1 m 20 cm đổi ra cm là bao nhiêu?', '1 m = 100 cm nên 100 cm + 20 cm = 120 cm.', '120 cm', ['hình học', 'đo lường', 'đổi đơn vị'], ['unit_length_basic', 'geometry_count']],
    [8, 1, 'Luyện tập chung chủ đề 1', 'Vận dụng tổng hợp kiến thức cộng, trừ, tìm số chưa biết và bảng nhân chia 2–5.', 'Đọc kỹ đề bài, xác định phép tính cần dùng rồi kiểm tra lại kết quả bằng phép tính ngược.', 'Tính 4 × 8 − 12.', '4 × 8 = 32; 32 − 12 = 20.', '20', ['luyện tập chung', 'tổng hợp'], ['expr_basic', 'find_unknown_addsub', 'div_table_4', 'mul_table_2_5']],

    // T2: Bài 9–15 (Tập 1)
    [9, 2, 'Bảng nhân 6, bảng chia 6', 'Hình thành và thuộc bảng nhân 6, bảng chia 6.', 'Mỗi bước trong bảng nhân 6 tăng thêm 6 đơn vị. Chia cho 6 là tìm số khi biết 6 lần số đó.', 'Một khay có 6 chiếc bánh. Hỏi 7 khay có bao nhiêu chiếc bánh?', '6 × 7 = 42 chiếc bánh.', '42 chiếc bánh', ['bảng nhân 6', 'bảng chia 6'], ['mul_table_6', 'div_table_6']],
    [10, 2, 'Bảng nhân 7, bảng chia 7', 'Thuộc và vận dụng bảng nhân 7, bảng chia 7.', 'Một tuần lễ có 7 ngày nên bảng 7 rất tiện khi tính số ngày theo tuần.', '5 tuần lễ có bao nhiêu ngày?', '7 × 5 = 35 ngày.', '35 ngày', ['bảng nhân 7', 'bảng chia 7', 'tuần lễ'], ['mul_table_7', 'div_table_7']],
    [11, 2, 'Bảng nhân 8, bảng chia 8', 'Thuộc và vận dụng bảng nhân 8, bảng chia 8.', 'Ta có thể nhẩm 8 × n bằng cách lấy 4 × n rồi nhân đôi.', 'Tính 8 × 6 và 48 : 8.', '4 × 6 = 24, nhân đôi được 48; nên 48 : 8 = 6.', '48 và 6', ['bảng nhân 8', 'bảng chia 8'], ['mul_table_8', 'div_table_8']],
    [12, 2, 'Bảng nhân 9, bảng chia 9', 'Thuộc và vận dụng bảng nhân 9, bảng chia 9.', 'Mẹo nhẩm nhanh: 9 × n = 10 × n − n. Từ 9 × 1 đến 9 × 10, tổng các chữ số của mỗi tích bằng 9.', 'Tính 9 × 7.', '10 × 7 − 7 = 70 − 7 = 63.', '63', ['bảng nhân 9', 'bảng chia 9'], ['mul_table_9', 'div_table_9']],
    [13, 2, 'Tìm thành phần trong phép nhân, phép chia', 'Tìm thừa số, số bị chia hoặc số chia chưa biết.', 'Muốn tìm thừa số chưa biết, lấy tích chia thừa số đã biết. Muốn tìm số bị chia, lấy thương nhân số chia. Trong phép chia hết có thương khác 0, lấy số bị chia chia cho thương để tìm số chia.', 'Tìm x biết 56 : x = 7.', 'x = 56 : 7 = 8. Thử lại: 56 : 8 = 7.', '8', ['tìm thừa số', 'số bị chia', 'số chia'], ['find_unknown_muldiv']],
    [14, 2, 'Một phần mấy', 'Nhận biết 1/2, 1/3, ..., 1/9 của một hình hoặc một số.', 'Chia đều thành n phần bằng nhau và lấy 1 phần thì ta được 1/n. Muốn tìm 1/n của một số, ta lấy số đó chia cho n.', 'Tìm 1/4 của 24 viên bi.', '24 : 4 = 6 viên bi.', '6 viên bi', ['một phần mấy', 'phân số đơn vị'], ['fraction_of_number']],
    [15, 2, 'Luyện tập chung bảng nhân chia 6–9', 'Ôn tập phối hợp các bảng nhân, chia 6, 7, 8, 9 và tìm thành phần chưa biết.', 'Kiểm tra phép chia bằng cách nhân ngược thương với số chia.', 'Tính 63 : 9 rồi cộng thêm 24.', '63 : 9 = 7. Lấy 7 + 24 = 31.', '31', ['luyện tập bảng nhân', 'luyện tập bảng chia'], ['mul_table_any', 'div_table_any']],

    // T3: Bài 16–22 (Tập 1)
    [16, 3, 'Điểm ở giữa, trung điểm của đoạn thẳng', 'Nhận biết điểm ở giữa 3 điểm thẳng hàng và trung điểm chia đôi đoạn thẳng.', 'Điểm M là trung điểm của đoạn AB khi A, M, B thẳng hàng, M nằm giữa A và B và AM = MB.', 'Đoạn AB dài 14 cm, M là trung điểm AB. Hỏi AM dài mấy cm?', 'AM = 14 : 2 = 7 cm.', '7 cm', ['điểm ở giữa', 'trung điểm', 'đoạn thẳng'], ['midpoint']],
    [17, 3, 'Hình tròn. Tâm, bán kính, đường kính của hình tròn', 'Nhận biết tâm O, bán kính r và đường kính d của hình tròn.', 'Trong cùng một hình tròn, đường kính đi qua tâm và dài gấp 2 lần bán kính: d = 2 × r.', 'Hình tròn bán kính 6 cm có đường kính dài bao nhiêu?', 'd = 2 × 6 = 12 cm.', '12 cm', ['hình tròn', 'tâm', 'bán kính', 'đường kính'], ['circle_radius_diameter']],
    [18, 3, 'Góc, góc vuông, góc không vuông', 'Phân biệt góc vuông và góc không vuông bằng ê ke.', 'Một góc gồm 1 đỉnh và 2 cạnh. Đặt góc vuông của ê ke trùng đỉnh và một cạnh để kiểm tra.', 'Hình chữ nhật có mấy góc vuông?', 'Hình chữ nhật có 4 góc vuông ở 4 đỉnh.', '4 góc vuông', ['góc', 'góc vuông', 'ê ke'], ['right_angle']],
    [19, 3, 'Hình tam giác, hình tứ giác. Hình chữ nhật, hình vuông', 'Phân biệt số đỉnh, số cạnh và đặc điểm cạnh của hình chữ nhật, hình vuông.', 'Hình chữ nhật có 4 góc vuông, các cạnh đối diện bằng nhau. Hình vuông có 4 góc vuông và 4 cạnh đều bằng nhau.', 'Một hình vuông cạnh 5 cm có bao nhiêu cạnh dài 5 cm?', 'Cả 4 cạnh của hình vuông đều dài 5 cm.', '4 cạnh', ['tam giác', 'tứ giác', 'hình chữ nhật', 'hình vuông'], ['geometry_count']],
    [20, 3, 'Thực hành vẽ góc vuông, vẽ đường tròn, hình vuông, hình chữ nhật', 'Rèn kỹ năng vẽ chính xác bằng thước thẳng, ê ke và compa.', 'Khi vẽ đường tròn, cố định mũi nhọn compa ở tâm và mở khoảng cách đúng bằng bán kính.', 'Muốn vẽ đường tròn đường kính 10 cm, mở compa rộng mấy cm?', 'Bán kính = 10 : 2 = 5 cm.', '5 cm', ['vẽ đường tròn', 'compa', 'vẽ góc vuông'], ['circle_radius_diameter']],
    [21, 3, 'Khối lập phương, khối hộp chữ nhật', 'Nhận biết đỉnh, cạnh, mặt của khối lập phương và khối hộp chữ nhật.', 'Cả khối lập phương và khối hộp chữ nhật đều có 6 mặt, 8 đỉnh và 12 cạnh. Khối lập phương có 6 mặt đều là hình vuông bằng nhau.', 'Mỗi khối hộp chữ nhật có tất cả bao nhiêu đỉnh?', 'Khối hộp chữ nhật có 8 đỉnh.', '8 đỉnh', ['khối lập phương', 'khối hộp chữ nhật', 'đỉnh', 'cạnh', 'mặt'], ['solid_count']],
    [22, 3, 'Luyện tập chung hình phẳng, hình khối', 'Củng cố trung điểm, đường kính – bán kính, góc vuông và đếm đỉnh/cạnh/mặt.', 'Quan sát kỹ tên hình và tính chất đặc trưng trước khi trả lời.', 'Khối lập phương có mấy mặt hình vuông?', 'Có 6 mặt đều là hình vuông bằng nhau.', '6 mặt', ['luyện tập hình học'], ['geometry_count', 'solid_count', 'midpoint', 'circle_radius_diameter', 'right_angle']],

    // T4: Bài 23–29 (Tập 1)
    [23, 4, 'Nhân số có hai chữ số với số có một chữ số', 'Đặt tính nhân số có hai chữ số với số có một chữ số (không nhớ và có nhớ).', 'Nhân lần lượt từ hàng đơn vị đến hàng chục, nhớ cộng phần nhớ vào tích hàng chục.', 'Tính 24 × 3.', '3 × 4 = 12 viết 2 nhớ 1; 3 × 2 + 1 = 7. Kết quả là 72.', '72', ['nhân hai chữ số', 'nhân có nhớ'], ['mul_2d_1d']],
    [24, 4, 'Gấp một số lên một số lần', 'Giải bài toán gấp một số lên k lần bằng phép nhân.', 'Muốn gấp một số lên nhiều lần, ta lấy số đó nhân với số lần.', 'Lan có 7 quyển vở, số vở của Minh gấp 3 lần Lan. Minh có mấy quyển?', '7 × 3 = 21 quyển vở.', '21 quyển vở', ['gấp một số lên', 'gấp mấy lần'], ['scale_up']],
    [25, 4, 'Phép chia hết và phép chia có dư', 'Phân biệt chia hết (dư 0) và chia có dư (số dư luôn nhỏ hơn số chia, không chia cho 0).', 'Trong phép chia có dư: Số bị chia = Thương × Số chia + Số dư, với 0 < Số dư < Số chia. Không bao giờ được chia cho 0.', 'Tính 29 : 4.', '4 × 7 = 28, còn dư 29 − 28 = 1 (vì 1 < 4).', '7 dư 1', ['chia hết', 'chia có dư', 'số dư', 'chia 0'], ['div_rem', 'div_zero_guard']],
    [26, 4, 'Chia số có hai chữ số cho số có một chữ số', 'Đặt tính chia từ hàng chục rồi hạ hàng đơn vị.', 'Mỗi lượt chia thực hiện 3 bước: chia, nhân ngược, trừ lấy dư. Luôn kiểm tra số dư nhỏ hơn số chia.', 'Tính 74 : 3.', '7 chia 3 được 2 dư 1; hạ 4 thành 14 chia 3 được 4 dư 2.', '24 dư 2', ['chia hai chữ số'], ['div_2d_1d', 'div_rem']],
    [27, 4, 'Giảm một số đi một số lần', 'Giải bài toán giảm một số đi k lần bằng phép chia.', 'Muốn giảm một số đi nhiều lần, ta lấy số đó chia cho số lần.', 'Giảm 36 đi 4 lần được mấy?', '36 : 4 = 9.', '9', ['giảm một số đi'], ['scale_down']],
    [28, 4, 'Bài toán giải bằng hai bước tính', 'Phân tích câu hỏi, tìm đại lượng trung gian trước khi tìm đáp số cuối.', 'Bước 1 tìm số chưa biết theo điều kiện đề cho; bước 2 dùng kết quả đó trả lời câu hỏi chính.', 'Ngăn trên có 12 quyển sách, ngăn dưới ít hơn ngăn trên 4 quyển. Cả hai ngăn có mấy quyển?', 'Bước 1: 12 − 4 = 8 quyển. Bước 2: 12 + 8 = 20 quyển.', '20 quyển', ['hai bước tính', 'giải toán'], ['two_step_word']],
    [29, 4, 'Luyện tập chung nhân chia phạm vi 100', 'Thành thạo nhân, chia có dư, gấp lên và giảm đi một số lần.', 'Kiểm tra lại phép chia có dư bằng công thức: thương × số chia + số dư = số bị chia.', 'Tính 19 × 4 và kiểm tra 43 : 5.', '19 × 4 = 76; 43 : 5 = 8 dư 3 (vì 8 × 5 + 3 = 43).', '76; 8 dư 3', ['luyện tập phạm vi 100'], ['mul_2d_1d', 'div_rem']],

    // T5: Bài 30–35 (Tập 1)
    [30, 5, 'Mi-li-mét', 'Nhận biết đơn vị mi-li-mét (mm) và đổi cm ↔ mm.', '1 cm = 10 mm. Mi-li-mét dùng đo vật rất nhỏ như bề dày quyển vở hay hạt đậu.', 'Đổi 4 cm 5 mm ra mm.', '4 cm = 40 mm; 40 + 5 = 45 mm.', '45 mm', ['mi-li-mét', 'mm', 'độ dài'], ['unit_mm']],
    [31, 5, 'Gam', 'Nhận biết đơn vị khối lượng gam (g) và đổi kg ↔ g.', '1 kg = 1 000 g. Gam dùng cân vật nhẹ như quả trứng, túi kẹo nhỏ.', 'Mở rộng sau bài 45 · 2 kg 300 g bằng bao nhiêu gam?', '2 000 g + 300 g = 2 300 g.', '2 300 g', ['gam', 'g', 'kg', 'khối lượng'], ['unit_gram']],
    [32, 5, 'Mi-li-lít', 'Nhận biết đơn vị dung tích mi-li-lít (ml) và đổi l ↔ ml.', '1 l = 1 000 ml. Mi-li-lít dùng đong lượng chất lỏng nhỏ như cốc sữa hay lọ thuốc.', 'Mở rộng sau bài 45 · 1 l 250 ml bằng bao nhiêu ml?', '1 000 ml + 250 ml = 1 250 ml.', '1 250 ml', ['mi-li-lít', 'ml', 'lít', 'dung tích'], ['unit_ml']],
    [33, 5, 'Nhiệt độ. Đơn vị đo nhiệt độ', 'Đọc nhiệt kế theo đơn vị độ C (°C) và so sánh nóng – lạnh.', 'Nhiệt độ càng cao thì càng nóng; nước đá tan ở 0 °C, nước sôi ở 100 °C.', 'Buổi sáng 24 °C, buổi trưa tăng thêm 7 °C. Buổi trưa bao nhiêu độ C?', '24 + 7 = 31 °C.', '31 °C', ['nhiệt độ', 'độ c', 'nhiệt kế'], ['unit_temp']],
    [34, 5, 'Thực hành và trải nghiệm với các đơn vị đo', 'So sánh, cộng trừ số đo cùng đơn vị trong tình huống hằng ngày.', 'Nếu hai số đo khác đơn vị, hãy đổi về cùng một đơn vị trước khi tính.', 'Chai nước 1 l rót ra 350 ml thì còn lại bao nhiêu ml?', '1 l = 1 000 ml; 1 000 − 350 = 650 ml.', '650 ml', ['thực hành đo', 'so sánh số đo'], ['unit_ml', 'unit_gram', 'unit_mm']],
    [35, 5, 'Luyện tập chung đo lường', 'Tổng hợp đổi đơn vị mm, g, ml và tính toán nhiệt độ.', 'Ghi rõ đơn vị kèm theo đáp số để bài làm chính xác.', 'Mở rộng sau bài 45 · Đổi 3 kg 50 g ra g.', '3 × 1 000 + 50 = 3 050 g.', '3 050 g', ['luyện tập đo lường'], ['unit_mm', 'unit_gram', 'unit_ml', 'unit_temp']],

    // T6: Bài 36–40 (Tập 1)
    [36, 6, 'Nhân số có ba chữ số với số có một chữ số', 'Đặt tính nhân số có ba chữ số với số có một chữ số (không nhớ và có nhớ).', 'Nhân từ phải sang trái: đơn vị, chục, trăm; cộng dồn phần nhớ sang hàng bên trái.', 'Tính 214 × 3.', '3 × 4 = 12 viết 2 nhớ 1; 3 × 1 + 1 = 4; 3 × 2 = 6.', '642', ['nhân ba chữ số'], ['mul_3d_1d']],
    [37, 6, 'Chia số có ba chữ số cho số có một chữ số', 'Thực hiện chia từ hàng trăm, hạ hàng chục rồi hàng đơn vị.', 'Nếu chữ số hàng trăm nhỏ hơn số chia, ta gộp hai chữ số đầu để chia.', 'Tính 648 : 3.', '6 : 3 = 2; 4 : 3 = 1 dư 1; 18 : 3 = 6.', '216', ['chia ba chữ số'], ['div_3d_1d']],
    [38, 6, 'Biểu thức số. Tính giá trị của biểu thức số', 'Thực hiện đúng thứ tự phép tính trong biểu thức có và không có dấu ngoặc.', 'Trong ngoặc tính trước. Nếu không có ngoặc: nhân, chia trước rồi mới cộng, trừ; cùng mức thì tính từ trái sang phải.', 'Tính 12 + 4 × 5 và (12 + 4) × 5.', '12 + 20 = 32; còn (12 + 4) × 5 = 16 × 5 = 80.', '32 và 80', ['biểu thức', 'thứ tự phép tính', 'dấu ngoặc'], ['expr_order']],
    [39, 6, 'So sánh số lớn gấp mấy lần số bé', 'Tìm số lớn gấp mấy lần số bé bằng phép chia.', 'Muốn biết số lớn gấp mấy lần số bé, ta lấy số lớn chia cho số bé (số bé khác 0).', 'Sợi dây đỏ dài 24 cm, sợi dây xanh dài 6 cm. Dây đỏ gấp mấy lần dây xanh?', '24 : 6 = 4 lần.', '4 lần', ['gấp mấy lần', 'so sánh gấp'], ['ratio_times']],
    [40, 6, 'Luyện tập chung nhân chia phạm vi 1000', 'Vận dụng nhân chia 3 chữ số, thứ tự phép tính và bài toán gấp mấy lần.', 'Đừng quên quy tắc nhân chia trước cộng trừ sau.', 'Tính (150 − 30) : 4.', '150 − 30 = 120; 120 : 4 = 30.', '30', ['luyện tập phạm vi 1000'], ['mul_3d_1d', 'div_3d_1d', 'expr_order']],

    // T7: Bài 41–44 (Tập 1)
    [41, 7, 'Ôn tập phép nhân, phép chia trong phạm vi 100, 1 000', 'Củng cố nhân chia có nhớ, chia có dư và chặn chia cho 0.', 'Kiểm tra phép chia bằng công thức Thương × Số chia + Số dư = Số bị chia.', 'Tính 125 × 4 và 250 : 6.', '125 × 4 = 500; 250 : 6 = 41 dư 4.', '500; 41 dư 4', ['ôn tập nhân chia', 'học kì 1'], ['mul_3d_1d', 'div_rem', 'div_zero_guard']],
    [42, 7, 'Ôn tập biểu thức số', 'Thành thạo tính biểu thức số có nhiều phép tính và dấu ngoặc.', 'Tách từng bước nhỏ để tránh nhầm thứ tự phép tính.', 'Tính 80 − 6 × 7.', '6 × 7 = 42; 80 − 42 = 38.', '38', ['ôn tập biểu thức'], ['expr_order']],
    [43, 7, 'Ôn tập hình học và đo lường học kì 1', 'Ôn trung điểm, đường kính, góc vuông, khối lập phương và mm/g/ml/°C.', 'Đổi về cùng đơn vị trước khi tính tổng hoặc hiệu số đo.', 'Hình tròn có bán kính 9 cm, đường kính dài bao nhiêu mm?', 'd = 18 cm = 180 mm.', '180 mm', ['ôn tập hình học đo lường'], ['circle_radius_diameter', 'unit_mm', 'unit_gram']],
    [44, 7, 'Ôn tập chung học kì 1', 'Tổng ôn cuối Tập 1 chuẩn bị sang Tập 2.', 'Kiểm tra cả phép tính và đơn vị của đáp số cuối cùng.', 'Có 45 quyển sách xếp vào các giá, mỗi giá 6 quyển. Đủ mấy giá đầy và còn dư mấy quyển?', '45 : 6 = 7 dư 3.', '7 giá dư 3 quyển', ['ôn tập học kì 1', 'tập 1'], ['div_rem', 'expr_order', 'two_step_word']],

    // T8: Bài 45–49 (Tập 2)
    [45, 8, 'Các số có bốn chữ số. Số 10 000', 'Đọc, viết và phân tích số theo hàng nghìn, trăm, chục, đơn vị đến 10 000.', 'Số có bốn chữ số gồm 4 hàng từ trái sang phải: nghìn, trăm, chục, đơn vị. Sau 9 999 là 10 000 (mười nghìn).', 'Phân tích số 4 205.', '4 205 = 4 000 + 200 + 0 + 5 (4 nghìn, 2 trăm, 0 chục, 5 đơn vị).', '4 000 + 200 + 5', ['bốn chữ số', 'hàng nghìn', '10000'], ['place_value_4d', 'compose_4d']],
    [46, 8, 'So sánh các số trong phạm vi 10 000', 'So sánh và sắp xếp các số có đến bốn chữ số.', 'Số nhiều chữ số hơn thì lớn hơn. Nếu cùng 4 chữ số, so lần lượt hàng nghìn → trăm → chục → đơn vị.', 'So sánh 5 382 và 5 328.', 'Hàng nghìn và trăm bằng nhau; hàng chục 8 > 2 nên 5 382 > 5 328.', '5 382 > 5 328', ['so sánh 10000'], ['compare_10000', 'order_10000']],
    [47, 8, 'Làm quen với chữ số La Mã', 'Đọc, viết và chuyển đổi chữ số La Mã từ I đến XX (1 đến 20).', 'Ba ký hiệu cơ bản là I (1), V (5), X (10). Đặt I bên trái V hoặc X là bớt 1 (IV = 4, IX = 9); đặt bên phải là cộng thêm (VI = 6, XII = 12).', 'Đổi 14 sang chữ số La Mã và đọc XIX.', '14 = 10 + 4 = XIV; XIX = 10 + 9 = 19.', 'XIV và 19', ['chữ số la mã', 'la mã', 'roman'], ['roman_to_arabic', 'arabic_to_roman']],
    [48, 8, 'Làm tròn số đến hàng chục, hàng trăm', 'Làm tròn số đúng quy tắc: từ 5 trở lên làm tròn lên, dưới 5 làm tròn xuống.', 'Nhìn chữ số ngay bên phải hàng cần làm tròn: nếu là 0, 1, 2, 3, 4 thì giữ nguyên và thay phần sau bằng 0; nếu là 5, 6, 7, 8, 9 thì cộng 1 vào hàng cần làm tròn.', 'Làm tròn 345 đến hàng chục và 650 đến hàng trăm.', '345 có hàng đơn vị là 5 nên làm tròn lên 350. 650 có hàng chục là 5 nên làm tròn lên 700.', '350 và 700', ['làm tròn', 'hàng chục', 'hàng trăm', 'quy tắc 5'], ['round_10', 'round_100']],
    [49, 8, 'Luyện tập chung các số đến 10 000', 'Củng cố đọc viết số 4 chữ số, so sánh, chữ số La Mã và làm tròn số.', 'Cẩn thận khi gặp chữ số 5 đúng ranh giới — luôn làm tròn lên!', 'Làm tròn 2 450 đến hàng trăm và đổi 19 sang La Mã.', '2 450 → 2 500; 19 → XIX.', '2 500 và XIX', ['luyện tập 10000', 'làm tròn 5'], ['round_100', 'roman_to_arabic', 'compare_10000']],

    // T9: Bài 50–53 (Tập 2)
    [50, 9, 'Chu vi hình tam giác, hình tứ giác, hình chữ nhật, hình vuông', 'Tính chu vi bằng tổng độ dài các cạnh và công thức nhanh cho hình chữ nhật, hình vuông.', 'Chu vi chữ nhật = (dài + rộng) × 2. Chu vi vuông = cạnh × 4 (cùng đơn vị đo).', 'Tính chu vi hình chữ nhật dài 8 cm, rộng 5 cm.', '(8 + 5) × 2 = 26 cm.', '26 cm', ['chu vi', 'hình chữ nhật', 'hình vuông', 'tam giác'], ['rect_perimeter', 'square_perimeter', 'polygon_perimeter']],
    [51, 9, 'Diện tích của một hình. Xăng-ti-mét vuông', 'Hiểu diện tích là độ lớn bề mặt và đọc, viết đơn vị cm².', '1 cm² là diện tích của một hình vuông có cạnh 1 cm. Đếm số ô vuông 1 cm² phủ kín hình.', 'Một hình ghép bởi 9 ô vuông 1 cm² có diện tích là bao nhiêu?', 'Có 9 ô nên diện tích là 9 cm².', '9 cm²', ['diện tích', 'cm²', 'cm2', 'xăng-ti-mét vuông'], ['grid_area']],
    [52, 9, 'Diện tích hình chữ nhật, diện tích hình vuông', 'Tính diện tích hình chữ nhật (dài × rộng) và hình vuông (cạnh × cạnh) theo đơn vị cm².', 'Lưu ý không nhầm giữa chu vi (cm) và diện tích (cm²). Hai cạnh phải cùng đơn vị đo.', 'Tính diện tích hình chữ nhật dài 9 cm, rộng 4 cm và hình vuông cạnh 6 cm.', 'Chữ nhật: 9 × 4 = 36 cm². Vuông: 6 × 6 = 36 cm².', '36 cm²', ['diện tích hình chữ nhật', 'diện tích hình vuông', 'cm²'], ['rect_area', 'square_area']],
    [53, 9, 'Luyện tập chung chu vi và diện tích', 'Phân biệt rõ câu hỏi chu vi (viền ngoài, cm) và diện tích (bề mặt, cm²).', 'Kiểm tra lại đơn vị: chu vi ghi cm, diện tích ghi cm².', 'Hình vuông cạnh 7 cm có chu vi và diện tích bao nhiêu?', 'Chu vi = 7 × 4 = 28 cm; Diện tích = 7 × 7 = 49 cm².', '28 cm và 49 cm²', ['luyện tập chu vi diện tích'], ['rect_perimeter', 'rect_area', 'square_perimeter', 'square_area']],

    // T10: Bài 54–58 (Tập 2)
    [54, 10, 'Phép cộng trong phạm vi 10 000', 'Đặt tính cộng số có bốn chữ số (không nhớ và có nhớ).', 'Đặt thẳng hàng đơn vị, chục, trăm, nghìn; cộng từ phải sang trái.', 'Tính 3 456 + 2 178.', '6+8=14 nhớ 1; 5+7+1=13 nhớ 1; 4+1+1=6; 3+2=5.', '5 634', ['cộng 10000'], ['add_10000']],
    [55, 10, 'Phép trừ trong phạm vi 10 000', 'Đặt tính trừ số có bốn chữ số có nhớ.', 'Nếu chưa đủ trừ, đổi một đơn vị của hàng bên trái thành mười đơn vị ở hàng đang tính.', 'Tính 7 240 − 3 518.', 'Đổi một chục để tính 10 − 8 = 2. Còn 3 chục, trừ 1 còn 2. Đổi một nghìn để tính 12 − 5 = 7 trăm. Còn 6 nghìn, trừ 3 còn 3.', '3 722', ['trừ 10000'], ['sub_10000']],
    [56, 10, 'Nhân số có bốn chữ số với số có một chữ số', 'Đặt tính nhân số 4 chữ số với số 1 chữ số.', 'Nhân lần lượt từ đơn vị, chục, trăm đến nghìn, cộng dồn số nhớ cẩn thận.', 'Tính 1 205 × 4.', '4×5=20 nhớ 2; 4×0+2=2; 4×2=8; 4×1=4.', '4 820', ['nhân 4 chữ số'], ['mul_4d_1d']],
    [57, 10, 'Chia số có bốn chữ số cho số có một chữ số', 'Thực hiện chia từ hàng nghìn sang hàng đơn vị, xử lý chia có dư.', 'Nhớ viết chữ số 0 vào thương khi hạ một hàng xuống mà không đủ chia.', 'Tính 4 128 : 4.', '4:4=1; hạ 1 không đủ chia viết 0; hạ 2 được 12:4=3; hạ 8 được 8:4=2.', '1 032', ['chia 4 chữ số'], ['div_4d_1d', 'div_rem']],
    [58, 10, 'Luyện tập chung phạm vi 10 000', 'Phối hợp cộng, trừ, nhân, chia trong phạm vi 10 000.', 'Đọc kỹ dấu phép tính và kiểm tra lại bằng phép ngược.', 'Tính 2 500 + 1 500 × 2.', '1 500 × 2 = 3 000; 2 500 + 3 000 = 5 500.', '5 500', ['luyện tập 10000'], ['add_10000', 'sub_10000', 'mul_4d_1d', 'div_4d_1d']],

    // T11: Bài 59–62 (Tập 2)
    [59, 11, 'Các số có năm chữ số. Số 100 000', 'Đọc, viết và phân tích số đến 100 000 theo hàng chục nghìn đến đơn vị.', 'Các hàng từ trái sang phải: chục nghìn, nghìn, trăm, chục, đơn vị. Sau 99 999 là 100 000 (một trăm nghìn).', 'Phân tích số 34 508.', '34 508 = 30 000 + 4 000 + 500 + 8.', '30 000 + 4 000 + 500 + 8', ['năm chữ số', '100000', 'hàng chục nghìn'], ['place_value_5d', 'compose_5d']],
    [60, 11, 'So sánh các số trong phạm vi 100 000', 'So sánh số có năm chữ số từ hàng chục nghìn trở xuống.', 'Đếm số chữ số trước; nếu bằng nhau, so từng hàng từ trái sang phải.', 'So sánh 62 410 và 62 199.', 'Chục nghìn và nghìn bằng nhau; hàng trăm 4 > 1 nên 62 410 > 62 199.', '62 410 > 62 199', ['so sánh 100000'], ['compare_100000', 'order_100000']],
    [61, 11, 'Làm tròn số đến hàng nghìn, hàng chục nghìn', 'Làm tròn đúng theo chữ số ngay sau hàng cần làm tròn (quy tắc 5 làm tròn lên).', 'Làm tròn hàng nghìn: xét hàng trăm (≥ 5 lên). Làm tròn hàng chục nghìn: xét hàng nghìn (≥ 5 lên).', 'Làm tròn 47 500 đến hàng nghìn và 65 200 đến hàng chục nghìn.', '47 500 → 48 000 (vì hàng trăm là 5). 65 200 → 70 000 (vì hàng nghìn là 5).', '48 000 và 70 000', ['làm tròn hàng nghìn', 'làm tròn hàng chục nghìn', 'quy tắc 5'], ['round_1000', 'round_10000']],
    [62, 11, 'Luyện tập chung các số đến 100 000', 'Củng cố đọc viết, so sánh và làm tròn số đến 100 000.', 'Chú ý viết đủ các chữ số 0 ở cuối sau khi làm tròn.', 'Làm tròn 25 499 đến hàng chục nghìn.', 'Hàng nghìn là 5 nên làm tròn lên 30 000.', '30 000', ['luyện tập 100000'], ['round_1000', 'round_10000', 'compare_100000']],

    // T12: Bài 63–65 (Tập 2)
    [63, 12, 'Phép cộng trong phạm vi 100 000', 'Đặt tính cộng các số có năm chữ số.', 'Thẳng cột 5 hàng và cộng từ phải sang trái, nhớ cẩn thận khi tổng ≥ 10.', 'Tính 24 350 + 18 720.', '0; 7; 10 nhớ 1; 13 nhớ 1; 4 → 43 070.', '43 070', ['cộng 100000'], ['add_100000']],
    [64, 12, 'Phép trừ trong phạm vi 100 000', 'Đặt tính trừ các số có năm chữ số có nhớ.', 'Luôn kiểm tra lại bằng cách lấy hiệu cộng số trừ.', 'Tính 52 000 − 17 450.', '52 000 − 17 450 = 34 550. Thử lại: 34 550 + 17 450 = 52 000.', '34 550', ['trừ 100000'], ['sub_100000']],
    [65, 12, 'Luyện tập chung cộng trừ phạm vi 100 000', 'Giải bài toán nhiều bước với số liệu đến 100 000.', 'Ước lượng nhanh bằng cách làm tròn để phát hiện sai sót lớn.', 'Cửa hàng có 30 000 kg gạo, bán đi 12 400 kg rồi nhập thêm 8 600 kg. Hỏi còn bao nhiêu kg?', '30 000 − 12 400 + 8 600 = 26 200 kg.', '26 200 kg', ['luyện tập cộng trừ 100000'], ['stock_change', 'add_100000', 'sub_100000']],

    // T13: Bài 66–69 (Tập 2)
    [66, 13, 'Xem đồng hồ. Tháng – năm', 'Đọc đồng hồ chính xác đến từng phút (cả giờ hơn và giờ kém) và nhớ số ngày trong các tháng.', 'Mỗi vạch nhỏ của kim phút là 1 phút; từ số này sang số kia là 5 phút. Tháng 1, 3, 5, 7, 8, 10, 12 có 31 ngày; tháng 4, 6, 9, 11 có 30 ngày; tháng 2 có 28 hoặc 29 ngày.', '8 giờ 45 phút còn gọi là mấy giờ kém mấy phút?', '60 − 45 = 15, nên gọi là 9 giờ kém 15 phút.', '9 giờ kém 15 phút', ['xem đồng hồ', 'xem giờ', 'tháng năm', 'số ngày'], ['clock_read', 'calendar_days']],
    [67, 13, 'Thực hành xem đồng hồ, xem lịch', 'Tính khoảng thời gian trôi qua giữa hai mốc giờ và xác định thứ/ngày trên lịch.', '1 giờ = 60 phút. Khi tổng số phút từ 60 trở lên, đổi 60 phút thành 1 giờ rồi cộng sang phần giờ.', 'Bắt đầu học lúc 7 giờ 40 phút, học xong sau 35 phút. Lúc đó là mấy giờ?', '40 + 35 = 75 phút = 1 giờ 15 phút → 8 giờ 15 phút.', '8 giờ 15 phút', ['tính giờ', 'thời gian', 'lịch'], ['time_elapsed', 'calendar_shift', 'clock_read']],
    [68, 13, 'Tiền Việt Nam', 'Nhận biết mệnh giá tiền Việt Nam, tính tổng tiền và tính tiền thừa khi mua bán.', 'Tiền thừa = Số tiền đưa − Tổng tiền mua hàng. Nếu đưa ít hơn giá mua thì chưa đủ tiền.', 'Em mua quyển vở 12 000 đồng, đưa cô bán hàng tờ 20 000 đồng. Cô trả lại bao nhiêu tiền?', '20 000 − 12 000 = 8 000 đồng.', '8 000 đồng', ['tiền việt nam', 'tiền thừa', 'mua bán'], ['money_change', 'money_sum']],
    [69, 13, 'Luyện tập chung đồng hồ, lịch, tiền Việt Nam', 'Vận dụng thực tế tính giờ, đếm ngày tháng và tính tiền thừa.', 'Kiểm tra kỹ đơn vị đồng, giờ, phút, ngày.', 'Mua 2 cây bút mỗi cây 4 500 đồng, đưa 10 000 đồng. Tiền thừa là bao nhiêu?', '2 × 4 500 = 9 000 đồng; 10 000 − 9 000 = 1 000 đồng.', '1 000 đồng', ['luyện tập tiền', 'luyện tập đồng hồ'], ['money_change', 'clock_read', 'time_elapsed', 'calendar_shift']],

    // T14: Bài 70–72 (Tập 2)
    [70, 14, 'Nhân số có năm chữ số với số có một chữ số', 'Đặt tính nhân số có năm chữ số với số có một chữ số.', 'Nhân lần lượt 5 hàng từ đơn vị lên chục nghìn; ghi đúng vị trí phần nhớ.', 'Tính 12 304 × 3.', '3×4=12 nhớ 1; 3×0+1=1; 3×3=9; 3×2=6; 3×1=3 → 36 912.', '36 912', ['nhân 5 chữ số'], ['mul_5d_1d']],
    [71, 14, 'Chia số có năm chữ số cho số có một chữ số', 'Chia lần lượt từ hàng chục nghìn sang đơn vị, có và không có dư.', 'Nhớ quy tắc: số dư luôn nhỏ hơn số chia, và số chia không bao giờ bằng 0.', 'Tính 64 205 : 2.', '6:2=3; 4:2=2; 2:2=1; 0:2=0; 5:2=2 dư 1.', '32 102 dư 1', ['chia 5 chữ số', 'chia có dư'], ['div_5d_1d', 'div_rem']],
    [72, 14, 'Luyện tập chung nhân chia số nhiều chữ số', 'Kiểm tra kết quả nhân chia 5 chữ số và giải bài toán thực tế.', 'Thử lại phép chia bằng công thức: Thương × Số chia + Số dư = Số bị chia.', 'Tính 20 150 × 4.', '20 150 × 4 = 80 600.', '80 600', ['luyện tập nhân chia 5 chữ số'], ['mul_5d_1d', 'div_5d_1d']],

    // T15: Bài 73–75 (Tập 2)
    [73, 15, 'Thu thập, phân loại, ghi chép số liệu. Bảng số liệu', 'Đọc thông tin từ bảng số liệu đơn giản và tính tổng, hiệu, so sánh.', 'Đọc kỹ tên hàng và tên cột trước khi lấy số liệu trong bảng.', 'Số sách đọc: An 5 quyển, Bình 8 quyển, Chi 6 quyển. Cả ba bạn đọc bao nhiêu quyển?', '5 + 8 + 6 = 19 quyển sách.', '19 quyển', ['thống kê', 'bảng số liệu', 'thu thập số liệu'], ['stats_table', 'classify_data']],
    [74, 15, 'Khả năng xảy ra của một sự kiện', 'Dùng đúng từ chắc chắn, có thể, không thể cho các tình huống thực tế.', 'Chắc chắn: luôn xảy ra; Không thể: không bao giờ xảy ra; Có thể: có lúc xảy ra có lúc không.', 'Hộp chỉ có 5 viên bi xanh. Rút ngẫu nhiên 1 viên bi màu đỏ là sự kiện gì?', 'Không có bi đỏ trong hộp nên không thể rút được bi đỏ.', 'Không thể', ['xác suất', 'chắc chắn', 'có thể', 'không thể'], ['prob_event']],
    [75, 15, 'Thực hành và trải nghiệm thu thập, phân tích số liệu', 'Luyện tổng hợp đọc bảng số liệu và dự đoán khả năng xảy ra.', 'So sánh đúng giá trị lớn nhất, nhỏ nhất và chênh lệch giữa hai nhóm.', 'Bảng điểm: Tổ 1 có 14 điểm, Tổ 2 có 9 điểm. Tổ 1 hơn Tổ 2 mấy điểm?', '14 − 9 = 5 điểm.', '5 điểm', ['phân tích số liệu', 'xác suất'], ['stats_table', 'classify_data', 'prob_event']],

    // T16: Bài 76–81 (Tập 2)
    [76, 16, 'Ôn tập các số trong phạm vi 10 000, 100 000', 'Ôn đọc viết, cấu tạo số, so sánh, làm tròn quy tắc 5 và chữ số La Mã.', 'Kiểm tra lại cả quy tắc làm tròn (≥ 5 lên) và ký hiệu La Mã IV, IX, XIV, XIX.', 'Làm tròn 54 500 đến hàng nghìn.', 'Hàng trăm là 5 nên làm tròn lên 55 000.', '55 000', ['ôn tập cuối năm', 'làm tròn'], ['round_1000', 'roman_to_arabic', 'compare_100000']],
    [77, 16, 'Ôn tập phép cộng, phép trừ trong phạm vi 100 000', 'Thành thạo cộng trừ có nhớ và tìm thành phần chưa biết.', 'Luôn đặt thẳng cột và thử lại bằng phép ngược.', 'Tính 45 600 − 18 900.', '45 600 − 18 900 = 26 700.', '26 700', ['ôn tập cộng trừ'], ['add_100000', 'sub_100000']],
    [78, 16, 'Ôn tập phép nhân, phép chia trong phạm vi 100 000', 'Tổng ôn bảng nhân chia, nhân chia có nhớ, chia có dư và chặn chia cho 0.', 'Mỗi lượt chia: chia, nhân ngược, trừ lấy dư (số dư < số chia).', 'Tính 12 400 × 3 và 73 : 8.', '12 400 × 3 = 37 200; 73 : 8 = 9 dư 1.', '37 200; 9 dư 1', ['ôn tập nhân chia'], ['mul_5d_1d', 'div_rem', 'div_zero_guard']],
    [79, 16, 'Ôn tập hình học và đo lường', 'Tổng ôn chu vi, diện tích (cm²), đường kính – bán kính, mm/g/ml/°C, đồng hồ và tiền thừa.', 'Phân biệt chu vi (cm) và diện tích (cm²); đổi đơn vị trước khi tính.', 'Hình chữ nhật dài 12 cm, rộng 5 cm có diện tích bao nhiêu?', '12 × 5 = 60 cm².', '60 cm²', ['ôn tập hình học', 'cm²'], ['rect_area', 'rect_perimeter', 'money_change', 'clock_read']],
    [80, 16, 'Ôn tập bảng số liệu, khả năng xảy ra của một sự kiện', 'Củng cố đọc bảng số liệu và chọn đúng chắc chắn/có thể/không thể.', 'Chú ý tổng hợp đúng dữ kiện trong bảng trước khi so sánh.', 'Tung 1 đồng xu cân đối, mặt sấp xuất hiện là sự kiện gì?', 'Có thể xảy ra (vì có cả mặt sấp và mặt ngửa).', 'Có thể', ['ôn tập thống kê', 'ôn tập xác suất'], ['stats_table', 'prob_event']],
    [81, 16, 'Ôn tập chung cuối năm', 'Phối hợp nhiều kỹ năng. Chọn kiểm tra tổng hợp để thử sức với cả 16 chủ đề.', 'Đọc chậm, hiểu đúng câu hỏi và tự kiểm tra đơn vị sau mỗi phép tính.', 'Một sân chơi hình chữ nhật dài 9 m, rộng 6 m. Chừa 2 m làm cổng, cần bao nhiêu mét rào cho phần còn lại?', 'Cả đường bao dài (9 + 6) × 2 = 30 m. Trừ phần cổng, còn 30 − 2 = 28 m.', '28 m', ['ôn tập chung', 'cuối năm', 'tổng ôn'], ['round_10', 'roman_to_arabic', 'rect_area', 'money_change', 'clock_read', 'div_rem', 'fraction_of_number', 'stats_table', 'expr_order', 'sub_100000']]
  ];

  // Hoạt động ngoài màn hình. Không yêu cầu ghi âm, chụp ảnh hay nhập tên.
  const WORKSHOP = {
    1: 'Đọc số 608. Đổi chỗ chữ số hàng trăm và hàng đơn vị rồi so sánh hai số.',
    2: 'Tính 35 + 17 + 5 theo hai cách. Thử ghép 35 với 5 trước. Vì sao tổng không đổi?',
    7: 'Dùng thước đo chiều dài một chiếc bút. Đổi 1 dm thành cm rồi so sánh với chiều dài em đo.',
    14: 'Chia một dải giấy thành những phần bằng nhau. Tô đúng một phần rồi đọc tên phần đã tô.',
    15: 'Xếp các chấm thành 3 hàng, mỗi hàng 6 chấm. Xoay tờ giấy rồi viết hai phép nhân bằng nhau.',
    18: 'Đặt đỉnh ê ke vào một góc trang vở. Chỉnh một cạnh trùng mép giấy rồi kiểm tra cạnh kia.',
    20: 'Vẽ hình vuông cạnh 3 cm rồi hình chữ nhật dài 5 cm, rộng 3 cm. Dùng ê ke kiểm tra từng góc. Vẽ đường tròn bán kính 2 cm trên giấy riêng.',
    21: 'Quan sát hộp giấy. Chỉ từng mặt, đánh dấu đỉnh đã đếm rồi ghép hai hộp cùng cỡ thành một khối mới.',
    22: 'Gấp đôi một tờ giấy hình vuông theo đường chéo rồi mở ra. Chỉ hai tam giác và thử ghép chúng thành hình khác.',
    30: 'Đo bề dày một quyển vở bằng mm. Trên thước, chỉ 1 dm rồi đếm xem bằng bao nhiêu cm và mm.',
    34: 'Cùng người lớn đọc số trên cân, cốc đong nước và nhiệt kế phòng. Với mỗi dụng cụ, ghi trên giấy số đo và đơn vị.',
    38: 'So sánh (2 × 3) × 4 với 2 × (3 × 4). Giải thích bằng cách nhóm các hộp bút.',
    45: 'Đọc số 4 205 và viết số liền sau 9 999. Kể hai số tròn nghìn.',
    51: 'Dùng ô vuông cạnh 1 cm phủ kín một tấm thẻ nhỏ. Đếm ô, không chồng hay để hở.',
    59: 'Đọc 34 508. Viết số liền sau 99 999 và kể hai số tròn chục nghìn.',
    66: 'Đặt kim đồng hồ mô hình ở 8 giờ 43 phút. Viết giờ trên đồng hồ điện tử và nói theo cách giờ kém.',
    67: 'Mở lịch giấy, tìm thứ của ngày cuối tháng rồi đọc ngày kế tiếp.',
    68: 'Nhờ người lớn chỉ các tờ tiền thường dùng và hai tờ hai trăm nghìn, năm trăm nghìn. Chỉ nhận diện hai tờ lớn. Chơi bán hàng bằng thẻ giấy trong phạm vi một trăm nghìn đồng.',
    73: 'Kẻ bảng hai cột màu và số lượng. Phân loại bút theo màu, gạch một vạch cho mỗi bút rồi cộng để kiểm tra.',
    74: 'Trước khi tung một đồng xu một lần, em kể các mặt có thể xuất hiện. Tung thử rồi đối chiếu.',
    75: 'Ghi số vật hình tròn, tam giác và chữ nhật quanh bàn vào bảng. Nhóm nào nhiều nhất? Không ghi tên bạn.'
  };

  const LESSONS = Object.freeze(RAW_LESSONS.map(([
    number, topicId, title, objective, explanation, exPrompt, exSteps, exAnswer, keywords, practiceTypes
  ]) => {
    const topic = TOPICS[topicId - 1];
    const difficultyBand = number <= 27 ? 'basic' : number <= 54 ? 'advanced' : 'gifted';
    return Object.freeze({
      id: `math3-b${String(number).padStart(2, '0')}`,
      number,
      book: number <= 44 ? 1 : 2,
      topicId,
      topicCode: topic.code,
      topicTitle: topic.title,
      title,
      objective,
      explanation,
      example: Object.freeze({ prompt: exPrompt, steps: exSteps, answer: exAnswer }),
      keywords: Object.freeze(keywords),
      practiceTypes: Object.freeze(practiceTypes),
      difficultyBand,
      activity: WORKSHOP[number] || '',
      source: 'original',
      ...ISOLATION
    });
  }));

  const lessonByNumber = new Map(LESSONS.map(l => [l.number, l]));
  const topicById = new Map(TOPICS.map(t => [t.id, t]));

  function fold(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
  }

  function getLesson(number) {
    if (!Number.isInteger(number)) return null;
    return lessonByNumber.get(number) || null;
  }

  function getTopic(id) {
    if (!Number.isInteger(id)) return null;
    return topicById.get(id) || null;
  }

  function getLessonsByTopic(topicId) {
    return LESSONS.filter(l => l.topicId === topicId);
  }

  function getBookLessons(book) {
    return LESSONS.filter(l => l.book === book);
  }

  function searchLessons(query) {
    const q = fold(query).trim();
    if (!q) return LESSONS;
    const numMatch = q.match(/^(?:bai\s*)?(\d{1,2})$/);
    if (numMatch) {
      const exact = getLesson(Number(numMatch[1]));
      if (exact) return [exact];
    }
    return LESSONS.filter(l => {
      const hay = fold([`bai ${l.number}`, l.topicCode, l.topicTitle, l.title, l.objective, ...l.keywords].join(' '));
      return hay.includes(q);
    });
  }

  function validateCatalog() {
    const errors = [];
    if (TOPICS.length !== 16) errors.push(`expected 16 topics, got ${TOPICS.length}`);
    if (LESSONS.length !== 81) errors.push(`expected 81 lessons, got ${LESSONS.length}`);
    const seen = new Set();
    for (let n = 1; n <= 81; n++) {
      const l = getLesson(n);
      if (!l) { errors.push(`missing lesson ${n}`); continue; }
      if (seen.has(l.number)) errors.push(`duplicate lesson ${n}`);
      seen.add(l.number);
      const expectedBook = n <= 44 ? 1 : 2;
      if (l.book !== expectedBook) errors.push(`lesson ${n} book=${l.book} expected=${expectedBook}`);
      if (l.rights_status !== 'unverified' || l.publishable !== false || l.pilot !== false) {
        errors.push(`lesson ${n} isolation broken`);
      }
      if (l.source !== 'original' || !['basic', 'advanced', 'gifted'].includes(l.difficultyBand)) {
        errors.push(`lesson ${n} provenance or difficulty missing`);
      }
      if (!l.title || !l.objective || !l.explanation || !l.example?.prompt || !l.example?.answer || !l.example?.steps || !l.keywords?.length || !l.practiceTypes?.length) {
        errors.push(`lesson ${n} incomplete fields`);
      }
    }
    for (const t of TOPICS) {
      const members = getLessonsByTopic(t.id);
      if (members.some(l => l.number < t.lessonStart || l.number > t.lessonEnd || l.book !== t.book)) errors.push(`${t.code} membership`);
      const expectedCount = t.lessonEnd - t.lessonStart + 1;
      if (members.length !== expectedCount) errors.push(`${t.code} count=${members.length} expected=${expectedCount}`);
    }
    return errors;
  }

  function auditCurriculum() {
    const errors = validateCatalog();
    const topicIds = new Set(TOPICS.map(topic => topic.id));
    for (const area of CURRICULUM_AREAS) {
      if (!area.id || !area.title || !area.topics.length) errors.push(`invalid curriculum area ${area.id}`);
      for (const topicId of area.topics) {
        if (!topicIds.has(topicId)) errors.push(`area ${area.id} references missing topic ${topicId}`);
      }
      if (!LESSONS.some(lesson => area.topics.includes(lesson.topicId))) errors.push(`area ${area.id} has no lessons`);
      const coveredTypes = new Set(LESSONS.filter(lesson => area.topics.includes(lesson.topicId)).flatMap(lesson => lesson.practiceTypes));
      for (const requiredType of area.requiredTypes || []) {
        if (!coveredTypes.has(requiredType)) errors.push(`area ${area.id} missing practice type ${requiredType}`);
      }
    }
    return errors;
  }

  return {
    ISOLATION,
    CURRICULUM_AREAS,
    TOPICS,
    LESSONS,
    getLesson,
    getTopic,
    getLessonsByTopic,
    getBookLessons,
    searchLessons,
    validateCatalog,
    auditCurriculum
  };
})();

if (typeof module !== 'undefined') module.exports = learningDataMath3;
