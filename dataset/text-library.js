'use strict';
// Mandarin collection sentences with standard pinyin (tone numbers). Natural, easy to read.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TextLibrary = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const SENTENCES = [
    ['今天天气晴朗，我们一起去公园散步。','jin1 tian1 tian1 qi4 qing2 lang3 wo3 men5 yi4 qi3 qu4 gong1 yuan2 san4 bu4'],
    ['春眠不觉晓，处处闻啼鸟。','chun1 mian2 bu4 jue2 xiao3 chu4 chu4 wen2 ti2 niao3'],
    ['八百标兵奔北坡，炮兵并排北边跑。','ba1 bai3 biao1 bing1 ben1 bei3 po1 pao4 bing1 bing4 pai2 bei3 bian1 pao3'],
    ['妈妈买了一斤苹果和两斤香蕉。','ma1 ma5 mai3 le5 yi4 jin1 ping2 guo3 he2 liang3 jin1 xiang1 jiao1'],
    ['哥哥骑自行车去学校上课。','ge1 ge5 qi2 zi4 xing2 che1 qu4 xue2 xiao4 shang4 ke4'],
    ['小鱼在清澈的河水里游来游去。','xiao3 yu2 zai4 qing1 che4 de5 he2 shui3 li3 you2 lai2 you2 qu4'],
    ['爷爷喜欢喝茶，也喜欢下象棋。','ye2 ye5 xi3 huan5 he1 cha2 ye3 xi3 huan5 xia4 xiang4 qi2'],
    ['窗外的雪花慢慢飘落下来。','chuang1 wai4 de5 xue3 hua1 man4 man4 piao1 luo4 xia4 lai2'],
    ['他每天早上六点起床跑步。','ta1 mei3 tian1 zao3 shang4 liu4 dian3 qi3 chuang2 pao3 bu4'],
    ['这本书讲了一个有趣的故事。','zhe4 ben3 shu1 jiang3 le5 yi2 ge4 you3 qu4 de5 gu4 shi4'],
    ['姐姐穿着红色的裙子去参加晚会。','jie3 jie5 chuan1 zhe5 hong2 se4 de5 qun2 zi5 qu4 can1 jia1 wan3 hui4'],
    ['农民伯伯在田里辛勤地劳动。','nong2 min2 bo2 bo5 zai4 tian2 li3 xin1 qin2 de5 lao2 dong4'],
    ['飞机从机场起飞，飞向蓝天。','fei1 ji1 cong2 ji1 chang3 qi3 fei1 fei1 xiang4 lan2 tian1'],
    ['我喜欢吃饺子，也喜欢吃面条。','wo3 xi3 huan5 chi1 jiao3 zi5 ye3 xi3 huan5 chi1 mian4 tiao2'],
    ['老师让我们认真完成作业。','lao3 shi1 rang4 wo3 men5 ren4 zhen1 wan2 cheng2 zuo4 ye4'],
    ['月亮升起来了，星星眨着眼睛。','yue4 liang4 sheng1 qi3 lai2 le5 xing1 xing5 zha3 zhe5 yan3 jing5'],
    ['弟弟把玩具放在桌子上面。','di4 di5 ba3 wan2 ju4 fang4 zai4 zhuo1 zi5 shang4 mian4'],
    ['春天来了，花儿都开了。','chun1 tian1 lai2 le5 hua1r dou1 kai1 le5'],
    ['我们坐火车去北京旅游。','wo3 men5 zuo4 huo3 che1 qu4 bei3 jing1 lv3 you2'],
    ['小猫趴在沙发上睡觉。','xiao3 mao1 pa1 zai4 sha1 fa1 shang4 shui4 jiao4'],
    ['她唱歌的声音非常好听。','ta1 chang4 ge1 de5 sheng1 yin1 fei1 chang2 hao3 ting1'],
    ['请把窗户打开，让新鲜空气进来。','qing3 ba3 chuang1 hu4 da3 kai1 rang4 xin1 xian1 kong1 qi4 jin4 lai2'],
    ['奶奶做的饭菜特别香。','nai3 nai5 zuo4 de5 fan4 cai4 te4 bie2 xiang1'],
    ['孩子们在操场上快乐地玩耍。','hai2 zi5 men5 zai4 cao1 chang3 shang4 kuai4 le4 de5 wan2 shua3'],
    ['秋天的枫叶红得像火一样。','qiu1 tian1 de5 feng1 ye4 hong2 de5 xiang4 huo3 yi2 yang4'],
    ['他用铅笔在纸上画了一只鸟。','ta1 yong4 qian1 bi3 zai4 zhi3 shang4 hua4 le5 yi4 zhi1 niao3'],
    ['妹妹学会了游泳，高兴极了。','mei4 mei5 xue2 hui4 le5 you2 yong3 gao1 xing4 ji2 le5'],
    ['冬天到了，人们穿上了厚衣服。','dong1 tian1 dao4 le5 ren2 men5 chuan1 shang4 le5 hou4 yi1 fu5'],
    ['这条小路通向山顶的寺庙。','zhe4 tiao2 xiao3 lu4 tong1 xiang4 shan1 ding3 de5 si4 miao4'],
    ['朋友送给我一本好看的漫画书。','peng2 you5 song4 gei3 wo3 yi4 ben3 hao3 kan4 de5 man4 hua4 shu1'],
    ['雨停了，彩虹出现在天空。','yu3 ting2 le5 cai3 hong2 chu1 xian4 zai4 tian1 kong1'],
    ['我们应该珍惜时间，努力学习。','wo3 men5 ying1 gai1 zhen1 xi1 shi2 jian1 nu3 li4 xue2 xi2'],
    ['叔叔开车带我们去海边玩。','shu1 shu5 kai1 che1 dai4 wo3 men5 qu4 hai3 bian1 wan2'],
    ['她每天晚上读一会儿书再睡觉。','ta1 mei3 tian1 wan3 shang4 du2 yi2 hui4r shu1 zai4 shui4 jiao4'],
    ['公园里的湖水清清的，倒映着蓝天。','gong1 yuan2 li3 de5 hu2 shui3 qing1 qing1 de5 dao4 ying4 zhe5 lan2 tian1'],
    ['他把信放进信封，贴上邮票。','ta1 ba3 xin4 fang4 jin4 xin4 feng1 tie1 shang4 you2 piao4'],
    ['小狗摇着尾巴跑过来。','xiao3 gou3 yao2 zhe5 wei3 ba5 pao3 guo4 lai2'],
    ['姐姐的头发又黑又长。','jie3 jie5 de5 tou2 fa4 you4 hei1 you4 chang2'],
    ['我们一起唱一首欢快的歌。','wo3 men5 yi4 qi3 chang4 yi4 shou3 huan1 kuai4 de5 ge1'],
    ['太阳从东方升起，照亮大地。','tai4 yang2 cong2 dong1 fang1 sheng1 qi3 zhao4 liang4 da4 di4'],
    ['儿童的耳朵很灵敏。','er2 tong2 de5 er3 duo5 hen3 ling2 min3']
  ];
  return SENTENCES.map((s, i) => ({ id: 'text-' + String(i + 1).padStart(3, '0'), text: s[0], pinyin: s[1] }));
});
