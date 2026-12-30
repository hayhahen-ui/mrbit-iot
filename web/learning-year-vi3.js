'use strict';

const yearVi3 = ((Y, texts) => {
  const plan = [
    [2, [], 'Đọc rõ và tìm chi tiết', 'Nhận ra việc làm thân thiện'],
    [4, [1], 'Đọc rõ và tìm chi tiết', 'Tìm dấu hiệu thay đổi và phép so sánh'],
    [6, [1, 2], 'Đọc rõ và tìm chi tiết', 'Nối hình ảnh với sự vật thực'],
    [8, [2], 'Gắn lời kể với hoàn cảnh', 'Dùng từ chỉ nơi chốn theo trật tự'],
    [10, [1, 4], 'Gắn lời kể với hoàn cảnh', 'Sắp xếp việc làm và kết quả'],
    [12, [3, 5], 'Gắn lời kể với hoàn cảnh', 'Suy ra thái độ từ cử chỉ'],
    [15, [5, 6], 'Viết cho người đọc', 'Phân biệt mốc thời gian, viết thư ngắn'],
    [18, [6, 7], 'Viết cho người đọc', 'Tóm tắt vấn đề và cách giải quyết'],
    [20, [8], 'Quan sát và giải thích', 'Ghi quan sát bằng câu có mốc thời gian'],
    [22, [8], 'Quan sát và giải thích', 'Đặt lời đáp phù hợp với lượt nói'],
    [24, [9, 10], 'Quan sát và giải thích', 'Giải thích tác dụng của hình ảnh'],
    [26, [9, 10], 'Thông tin và thuyết trình', 'Viết thông báo đủ thông tin'],
    [28, [11], 'Thông tin và thuyết trình', 'Tả theo vật liệu và công dụng'],
    [30, [12, 13], 'Thông tin và thuyết trình', 'Nêu việc cần làm kèm lí do'],
    [32, [14], 'Sáng tạo và tổng kết', 'Đổi vai kể và viết tin'],
    [35, [11, 15], 'Sáng tạo và tổng kết', 'So sánh hình ảnh và nhìn lại tiến bộ']
  ];
  const topics = texts.map((a, i) => {
    const [to, requires, stage, goal] = plan[i];
    return { id: i + 1, term: i < 8 ? 1 : 2, start: i * 4 + 1, end: i * 4 + 4,
      title: a[0], from: i ? plan[i - 1][0] + 1 : 1, to, stage, goal, requires, challenge: a[11],
      prep: 'Giấy, bút, hai thẻ từ và người đọc mẫu. Đoán nội dung từ nhan đề.',
      trap: 'Kể điều tự đoán như một chi tiết đã có trong văn bản.' };
  });
  const speech = ['Hội thoại', 'Kể chuyện', 'Thuyết trình'];
  const lessons = topics.flatMap(t => {
    const a = texts[t.id - 1], talk = speech[(t.id - 1) % 3];
    const activities = [
      ['Đọc thành tiếng và đọc hiểu', 'Đọc trọn đoạn, ngắt câu và dẫn lại hai chi tiết.', 'Đánh dấu chỗ ngừng rồi đọc cho người lớn nghe.', 'Dừng giữa cụm từ hoặc thiếu căn cứ.'],
      ['Luyện từ và câu', 'Phân biệt từ trong ngữ cảnh và dùng đúng dấu cuối câu.', 'Dùng thẻ từ đặt câu, đổi mục đích nói rồi đọc lại.', 'Nhầm câu hỏi với câu kể.'],
      ['Chính tả và viết đoạn', 'Nghe viết một câu và viết đoạn ' + (t.term === 1 ? '3–4' : '4–6') + ' câu.', a[10], 'Quên dấu thanh, viết hoa đầu câu hoặc câu kết.'],
      ['Nghe, nói và cảm thụ · ' + talk, 'Nghe lấy hai ý, nói theo lượt và nêu cảm nhận có căn cứ.',
        'Nghe người lớn đọc, nhắc lại ý chính rồi ' + (talk === 'Hội thoại' ? 'đổi vai hỏi và đáp.' :
          talk === 'Kể chuyện' ? 'kể lại theo ba mốc.' : 'trình bày ý kiến và trả lời một câu hỏi.'), 'Lặp lời văn mà chưa nói được cảm nhận.']
    ];
    return activities.map(([skill, objective, activity, mistake], track) => ({
      number: t.start + track, topic: t.id, term: t.term, source: 'original', track, skill, title: skill + ' · ' + t.title,
      objective, core: t.goal + '. Lỗi cần tránh · ' + mistake, prep: t.prep, passage: a[1], activity, talk
    }));
  });
  function shuffle(list, seed) {
    const out = list.slice();
    let state = seed >>> 0;
    for (let i = out.length - 1; i > 0; i--) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const j = Math.floor(state / 4294967296 * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  const types = ['Chi tiết', 'Đọc hiểu', 'Từ trong câu', 'Dấu câu', 'Chính tả', 'Nối ý', 'Giao tiếp', 'Cảm thụ'];
  const tips = [
    'Tìm câu nói về đúng đối tượng được hỏi', 'Đọc lại đoạn trước và sau sự việc',
    'Đặt từ vào câu rồi xét nghĩa', 'Nghĩ về mục đích và giọng nói của người nói',
    'Đọc chậm, tách âm đầu, vần và thanh', 'Đọc liền hai vế, xét quan hệ giữa chúng',
    'Chú ý vai người nghe và thái độ người nói', 'Nối hình ảnh với điều xảy ra trong truyện'
  ];
  // Feedback for interpretation is tied to evidence in each original passage.
  const evidence = [
    'Mai đặt sách lên ghế khi bạn chưa đến. Hai mái đầu cùng nghiêng cho thấy các bạn đã cùng đọc.',
    'Cục bột phồng lên giống chiếc gối. Dáng phồng giúp Tú nhận ra bột đã nở.',
    'Nước phản chiếu cây và trời. Khi chim đi, mặt nước phẳng lại nên hình ảnh trở về.',
    'Gió đưa mùi bơ đi xa. Phúc đánh dấu từng mùi thay cho cách ghi tên địa điểm.',
    'Các túi giống nhau. Chữ trên nhãn cho biết từng loại hạt nên món quà của Ly có ích.',
    'Cô xách guốc và nhón chân, nhờ vậy người đọc thơ không bị ngắt quãng.',
    'Lá vàng gợi mùa thu nơi quê nhà. Cây đã nhú chồi cho thấy thời gian trôi qua.',
    'Mi giữ khoảng trắng giữa hai bờ cỏ để tạo lối đi nối hai phần tranh.',
    'Đất nứt vào ngày thứ ba, mầm nhú vào ngày thứ năm, cuối cùng lá mở như hai bàn tay.',
    'Khản giọng khiến Hà khó gọi. Hai chiếc khăn thay tiếng gọi, giúp hai bạn liên lạc.',
    'Đốm sáng nhỏ bay chậm trên nền tối, gợi từng mũi chỉ nối nhau.',
    'Trang ghi số trang vào giấy riêng, vừa nhớ chỗ đọc vừa trả sách đúng quy ước.',
    'Các nan mành che bớt nắng nhưng vẫn cho ánh sáng qua khe. Mẹ tạo bóng mát bằng cách đan mành.',
    'Các bạn báo người lớn trước. Câu trên bảng đặt cạnh hình cá nên được hiểu là lời của cá.',
    'Mưa làm buổi diễn ngoài sân phải hoãn. Khi cùng thổi, mọi người đều tham gia vai gió.',
    'Mỗi tổ ghi việc nay đã làm được. Những dấu chân hướng ra ngoài trang gợi chặng đường tiếp theo.'
  ];
  function item(l, slot, seed) {
    const a = texts[l.topic - 1], n = l.track * 2 + slot;
    const row = a[2 + n];
    let [prompt, ...choices] = row, reason;
    if (n === 3) {
      prompt = row[0] + '. Chọn cách kết câu phù hợp.';
      choices = [row[2], ...['.', '?', '!'].filter(mark => mark !== row[2])].map(mark => row[1] + mark);
      reason = row[0] + ' nên dùng ' + ({ '.': 'dấu chấm', '?': 'dấu hỏi', '!': 'dấu chấm than' })[row[2]] + '.';
    } else if (n === 4) {
      prompt = 'Cụm nào viết đúng chính tả theo bài đọc?';
      choices = row.slice();
      reason = 'Đối chiếu từng tiếng với cụm “' + row[0] + '” trong bài.';
    } else if (n === 5) {
      reason = prompt.replace('…', choices[0]);
      prompt = 'Chọn từ nối thích hợp. ' + prompt;
    } else {
      reason = n === 6 ? 'Lời này đúng vai và tôn trọng người nghe.' :
        n === 7 || n === 1 ? evidence[l.topic - 1] :
        n === 2 ? 'Trong ngữ cảnh này, “' + choices[0] + '” phù hợp với yêu cầu “' + prompt + '”.' :
        'Đối chiếu đoạn “' + a[0] + '” để tìm chi tiết “' + choices[0] + '”.';
    }
    return Y.closed(types[n], prompt, shuffle(choices, seed + 7919 * l.number + 101 * n), choices[0], reason, tips[n]);
  }

  function performance(l, slot, mode) {
    const level = mode === 'basic' ? '' : ' Giải thích lựa chọn bằng một chi tiết cụ thể.';
    const length = l.term === 1 ? '3–4' : '4–6';
    const tasks = [
      [
        ['Đọc thành tiếng', l.activity, 'Đọc đúng các từ chính, không bỏ câu', 'Ngừng đúng ở dấu câu', 'Âm lượng đủ nghe hoặc thể hiện nhịp bằng chỉ tay'],
        ['Trình tự', 'Nói việc đầu tiên và việc cuối cùng.', 'Đúng cả hai mốc', 'Đúng thứ tự', 'Diễn đạt bằng lời của mình'],
        ['Đọc hiểu', 'Nêu ý chính và dẫn hai chi tiết.', 'Ý chính phù hợp với đoạn', 'Hai chi tiết có thật', 'Nối được chi tiết với ý chính']
      ],
      [
        ['Đặt câu', 'Chọn một từ trong bài và đặt câu mới.', 'Dùng từ đúng nghĩa', 'Câu đủ ý', 'Đúng chữ hoa và dấu cuối câu'],
        ['Mở rộng câu', 'Thêm thời gian hoặc nơi chốn vào câu vừa đặt.', 'Thêm thành phần phù hợp', 'Giữ ý ban đầu', 'Đọc ngắt đúng cụm'],
        ['Đổi kiểu câu', 'Đặt một câu kể và một câu hỏi về cùng một sự việc.', 'Đúng hai mục đích nói', 'Đúng dấu câu', 'Hai câu cùng nói về một việc']
      ],
      [
        ['Nghe viết', 'Người lớn đọc câu đầu của đoạn hai lần. Viết trên giấy rồi đối chiếu.', 'Không thiếu tiếng, sai tối đa một tiếng', 'Viết hoa và đặt dấu đúng', 'Tự dò lại âm đầu, vần và thanh'],
        ['Lập ý', 'Nêu ý mở, chi tiết chính và ý kết cho bài viết. ' + l.activity, 'Ba ý cùng đề', 'Có chi tiết cụ thể', 'Các ý đúng trật tự'],
        ['Viết đoạn', l.activity + ' Viết ' + length + ' câu trên giấy.', 'Đúng đề và đủ ' + length + ' câu', 'Liên kết ý, không lặp nguyên câu', 'Viết hoa, dùng dấu và soát chính tả']
      ],
      [
        ['Nghe hiểu', 'Nghe người lớn đọc lại, không nhìn bài. Nêu hai chi tiết.', 'Đúng hai chi tiết vừa nghe', 'Nêu đúng người hoặc vật liên quan', 'Nói lại bằng lời riêng'],
        ['Cảm thụ', 'Chọn hình ảnh đáng nhớ và nói vì sao em thích hoặc chưa thích.', 'Dẫn đúng một hình ảnh', 'Nêu cảm xúc của mình', 'Giải thích được mối liên hệ'],
        [l.talk, l.activity, ({ 'Hội thoại': 'Có ít nhất hai lượt hỏi đáp liên quan', 'Kể chuyện': 'Có mở, diễn biến, kết đúng trình tự',
          'Thuyết trình': 'Nêu ý kiến, lí do và trả lời câu hỏi' })[l.talk], 'Lấy chi tiết đúng từ bài', 'Diễn đạt rõ và lắng nghe phản hồi']
      ]
    ];
    let [skill, prompt, first, second, third] = tasks[l.track][slot - 2];
    if (mode === 'gifted' && slot === 4) {
      prompt = l.challenge + ' ' + ['Dẫn hai chi tiết.', 'Dùng cả câu hỏi và câu kể.', 'Viết thành đoạn liền ý.', 'Trình bày và trả lời một ý kiến khác.'][l.track];
      first = 'Hoàn thành cả thử thách và yêu cầu bổ sung';
      second = 'Có căn cứ trong văn bản và phân biệt phần tưởng tượng';
      third = 'Có cách diễn đạt riêng và giải thích được';
      skill = 'Sáng tạo · ' + skill;
    } else if (mode === 'advanced' && skill !== 'Nghe viết') {
      prompt += level;
      first += ' và giải thích có căn cứ';
    }
    return Y.open(skill, prompt, [first, second, third], 'Chia yêu cầu thành từng việc nhỏ rồi tự kiểm tra.');
  }
  const diagnostic = [
    ['Đọc', 'Mèo nằm trên thềm. Mèo nằm ở đâu?', 'trên thềm', 'dưới bàn', 'bên ao'],
    ['Từ', 'Từ nào chỉ hoạt động?', 'chạy', 'xanh', 'bàn'],
    ['Câu', 'Câu nào dùng để hỏi?', 'Bạn đi đâu?', 'Bạn đi đâu.', 'Bạn đi đâu!'],
    ['Viết', 'Cách viết nào đúng?', 'quyển vở', 'quyễn vở', 'quyển vỡ'],
    ['Nói', 'Khi được giúp đỡ em nói gì?', 'Cảm ơn bạn.', 'Chào buổi sáng.', 'Xin lỗi vì đến trễ.']
  ].map(([type, prompt, a, b, c], i) => Y.closed(type, prompt, shuffle([a, b, c], i * 7927), a,
    'Đọc lại cả câu và giải thích cách chọn.', 'Đọc chậm và chú ý tình huống'));
  return Y.define({ id: 'vi3', title: 'Tiếng Việt 3', grade: 3,
    entry: 'Từ lớp 2 · Đọc câu ngắn, nhận biết chữ hoa và dấu câu, nghe một lượt rồi trả lời.',
    exit: 'Sang lớp 4 · Lập dàn ý, so sánh hai văn bản và bảo vệ ý kiến bằng chi tiết.',
    lessons, topics, diagnostic, generate: (l, slot, mode, seed) => slot < 2 ? item(l, slot, seed) : performance(l, slot, mode) });
})(typeof require === 'function' ? require('./learning-year') : learningYear,
  typeof require === 'function' ? require('./learning-texts-vi3') : textsVi3);
if (typeof module !== 'undefined') module.exports = yearVi3;
