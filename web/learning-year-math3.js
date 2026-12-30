'use strict';

const yearMath3 = ((Y, data, solver) => {
  // Internal pacing only. Keep the original IDs and the 44/45 boundary.
  const plan = [
    [3, 'Nền số và nhóm bằng nhau', [], 'So sánh số, đặt tính và kiểm tra phép tính ngược', 'Thẻ trăm, chục, đơn vị và 20 hạt', 'Đặt lệch cột hoặc nhầm số trừ', 'Tạo hai phép trừ khác nhau có cùng hiệu rồi giải thích vì sao.'],
    [6, 'Nền số và nhóm bằng nhau', [1], 'Lập bảng 6–9 và chia thành các phần bằng nhau', 'Giấy kẻ ô và thẻ nhóm', 'Chia thành các phần không đều', 'Xếp 24 ô thành hai hình chữ nhật. Chỉ ra một phần ba ở cả hai hình.'],
    [8, 'Hình và phép tính trong 100', [1], 'Nhận diện điểm, góc, mặt và dựng hình', 'Ê ke, thước, compa có người lớn hỗ trợ, hộp giấy', 'Đếm nhầm mặt với cạnh hoặc nhầm điểm giữa với trung điểm', 'Vẽ hai đoạn khác độ dài có chung trung điểm và chứng minh bằng đo.'],
    [11, 'Hình và phép tính trong 100', [2], 'Phân biệt gấp, giảm, chia dư và giải hai bước', 'Que tính và khay chia nhóm', 'Số dư bằng hoặc lớn hơn số chia', 'Tìm tất cả số dưới 30 chia cho 5 dư 2. Giải thích vì sao không sót.'],
    [13, 'Đo và tính trong 1 000', [1, 3], 'Đọc thang đo và đổi về cùng đơn vị', 'Thước có vạch mm, nhãn g và ml', 'Cộng hai số đo khác đơn vị', 'Chia một lít nước vào ba cốc có số ml khác nhau theo hai cách. Kiểm tra tổng.'],
    [16, 'Đo và tính trong 1 000', [4], 'Đặt tính ba chữ số và giải thích thứ tự tính', 'Giấy ô vuông và thẻ dấu ngoặc', 'Quên nhớ, bỏ số 0 hoặc tính từ trái sang phải khi có nhân', 'Đặt ngoặc vào 8 + 4 × 3 để nhận hai kết quả. Lý giải sự khác biệt.'],
    [18, 'Ôn và chuyển kỳ', [3, 5, 6], 'Tự chọn phép tính và kiểm tra đơn vị', 'Ba thẻ lỗi đã gặp, thước và giấy nháp', 'Chọn phép tính theo từ khóa rời', 'Đặt hai đề khác nhau cho cùng biểu thức 24 : 3 + 6 và giải từng đề.'],
    [20, 'Hàng nghìn và hình phẳng', [7], 'Đọc, sắp thứ tự, làm tròn và đổi số La Mã', 'Bốn thẻ chữ số và trục số', 'Bỏ số 0 giữa hai hàng', 'Dùng 0, 2, 5, 8 mỗi thẻ một lần để lập số bốn chữ số bé nhất và lớn nhất.'],
    [22, 'Hàng nghìn và hình phẳng', [3, 6, 7], 'Phân biệt đường bao và phần mặt', 'Lưới ô vuông, dây và thước', 'Lẫn cm với cm²', 'Vẽ hai hình chữ nhật có chu vi 20 cm nhưng diện tích khác nhau.'],
    [24, 'Mở rộng đến 100 000', [6, 8], 'Thực hiện bốn phép tính đến 10 000', 'Bảng bốn cột và thẻ phép tính', 'Quên viết 0 vào thương', 'Lập hai phép chia hết khác nhau có thương 1 002 và kiểm tra ngược.'],
    [26, 'Mở rộng đến 100 000', [8], 'Đọc và làm tròn số có năm chữ số', 'Bảng hàng và hai mốc nghìn', 'Nhìn sai chữ số quyết định làm tròn', 'Tìm số bé nhất và lớn nhất làm tròn đến nghìn được 42 000.'],
    [28, 'Mở rộng đến 100 000', [10, 11], 'Cộng trừ có nhớ và ước lượng sai số', 'Giấy ô li và phiếu kho giả định', 'Quên nhớ qua nhiều hàng có 0', 'Hai kho có 50 000 kg. Tự chọn lượng chuyển để hai kho bằng nhau rồi giải thích.'],
    [30, 'Ứng dụng và dữ liệu', [12], 'Tính thời gian, tra lịch và trả tiền thừa', 'Mặt đồng hồ giấy, lịch và tiền giấy mô hình', 'Đổi giờ theo 100 phút hoặc nhầm tiền thừa với tổng', 'Lập hai lịch khác nhau gồm hai hoạt động và nghỉ 10 phút trong đúng một giờ.'],
    [32, 'Ứng dụng và dữ liệu', [10, 12], 'Nhân chia năm chữ số và thử lại', 'Bảng năm cột và thẻ số dư', 'Bỏ dư khi thử lại', 'Tìm hai số có năm chữ số cùng thương khi chia cho 6 nhưng số dư khác nhau.'],
    [33, 'Ứng dụng và dữ liệu', [7, 12], 'Đọc bảng và phân loại khả năng xảy ra', 'Thẻ màu, hộp kín và bảng kiểm đếm', 'Cho rằng có thể nghĩa là chắc chắn', 'Tạo hai hộp để rút được bi xanh là chắc chắn ở hộp này và chỉ có thể ở hộp kia.'],
    [35, 'Tổng hợp sang lớp 4', [9, 13, 14, 15], 'Giải thích bài liên mạch và tự kiểm tra kết quả', 'Giấy kẻ ô, thẻ giá và bảng thống kê', 'Quên bước trung gian hoặc đơn vị cuối', 'Thiết kế hai vườn cùng diện tích 24 m² có cạnh nguyên. So sánh số mét rào cần mua.']
  ];
  const topics = data.TOPICS.map((t, i) => {
    const [to, stage, requires, goal, prep, trap, challenge] = plan[i];
    return { id: t.id, title: t.title, start: t.lessonStart, end: t.lessonEnd, term: t.book,
      from: i ? plan[i - 1][0] + 1 : 1, to, stage, requires, goal, prep, trap, challenge };
  });
  const workshops = {
    7: 'Đo cạnh bàn theo cm rồi ghi lại bằng m và cm nếu đủ một mét.',
    18: 'Dùng ê ke thử ba góc trên đồ vật và phân loại.',
    20: 'Vẽ một góc vuông, một đường tròn và một hình chữ nhật. Chỉ tâm và kiểm góc bằng ê ke.',
    31: 'Dùng thẻ 1 kg và 250 g. Tính phần còn lại sau khi lấy 250 g.',
    32: 'Từ một lít nước, rót bớt một cốc 200 ml. Nêu cách tìm lượng còn lại.',
    35: 'Đổi một lít và một ki-lô-gam sang đơn vị nhỏ hơn. Nói rõ khi nào dùng mỗi đơn vị.'
  };
  const lessons = data.LESSONS.map(l => {
    const t = topics[l.topicId - 1];
    return { number: l.number, title: l.title, source: l.source, objective: l.objective,
      practiceTypes: l.practiceTypes, topic: l.topicId, term: l.book, skill: t.goal, core: l.explanation, prep: t.prep,
      activity: workshops[l.number] || l.activity || 'Tự tạo một ví dụ về “' + l.title + '”. Giải rồi kiểm tra bằng hình, phép tính ngược hoặc ước lượng.' };
  });
  const diagnostic = [
    ['Giá trị hàng', 'Số nào lớn nhất?', ['305', '350', '53'], '350', 'So sánh hàng trăm, rồi hàng chục.'],
    ['Cộng', '38 + 27 = ?', ['55', '65', '75'], '65', '8 cộng 7 được 15, nhớ một chục.'],
    ['Chia', '20 : 5 = ?', ['3', '4', '5'], '4', 'Bốn nhóm, mỗi nhóm năm.'],
    ['Đo', 'Một mét bằng bao nhiêu cm?', ['10', '100', '1000'], '100', 'Một mét gồm mười đoạn mười xăng-ti-mét.'],
    ['Hình', 'Hình tam giác có mấy cạnh?', ['2', '3', '4'], '3', 'Đếm các đoạn nối ba đỉnh liên tiếp.']
  ].map(args => Y.closed(...args, 'Vẽ hoặc dùng que tính để kiểm tra.'));
  function generate(l, slot, mode, seed) {
    const t = topics[l.topic - 1];
    if (slot === 4) {
      const extra = mode === 'gifted' ? ' Sau đó giải thử thách. ' + t.challenge :
        mode === 'advanced' ? ' Đổi một dữ kiện, dự đoán rồi kiểm tra lại.' : '';
      return Y.open('Thực hành', l.activity + extra, [
        'Thực hiện đúng yêu cầu của bài “' + l.title + '” và giải thích được cách làm' +
          (mode === 'gifted' ? ', giải đúng thử thách' : mode === 'advanced' ? ', giải đúng khi đổi dữ kiện' : ''),
        mode === 'basic' ? 'Dùng đúng thuật ngữ, hình hoặc đơn vị' : 'Kiểm chứng kết quả mới bằng một cách khác',
        'Tự chỉ ra và sửa được một lỗi có thể gặp'
      ], 'Làm mẫu trên giấy rồi kể lại từng bước.');
    }
    if (slot === 3 && mode !== 'basic') {
      return Y.open('Phản biện', 'Với bài “' + l.title + '”, nêu một cách làm sai và sửa lại.' +
        (mode === 'gifted' ? ' Tạo thêm phản ví dụ cho quy tắc sai.' : ''),
      ['Nêu đúng lỗi và cách sửa', 'Có ví dụ kiểm chứng', 'Giải thích vì sao cách sửa đúng'], 'Thử một trường hợp nhỏ.');
    }
    // A complete batch allows the existing solver to reroll duplicate prompts.
    const index = seed % l.practiceTypes.length;
    const batch = solver.generateQuiz(l.number, 4, seed, { mode: mode === 'basic' ? 'basic' : 'advanced', questionIndex: index });
    const q = batch[slot];
    const hint = q.hints[0];
    return Y.closed(q.type, q.prompt, q.choices, q.answerDisplay, q.explanation, hint,
      s => solver.gradeAnswer(q, s).correct, typeof q.answer === 'number');
  }
  if (data.auditCurriculum().length) throw new Error('math3 catalog');
  return Y.define({ id: 'math3', title: 'Toán 3', grade: 3,
    entry: 'Từ lớp 2 · Đọc số đến 1 000, cộng trừ, bảng 2 và 5, cm và m, hình cơ bản.',
    exit: 'Sang lớp 4 · Giải thích cấu tạo số lớn, kiểm tra phép tính nhiều bước và so sánh các phần bằng nhau.',
    topics, lessons, diagnostic, generate });
})(typeof require === 'function' ? require('./learning-year') : learningYear,
  typeof require === 'function' ? require('./learning-data-math3') : learningDataMath3,
  typeof require === 'function' ? require('./learning-solver-math3') : learningSolverMath3);
if (typeof module !== 'undefined') module.exports = yearMath3;
