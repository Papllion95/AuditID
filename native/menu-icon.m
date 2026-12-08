// menu-icon — 注入主 App 的菜单栏图标驱动（六态动效 + 右键菜单）
//
// 主 App 只有编译产物，没有源码可改；但它是 ad-hoc 签名、没有 hardened runtime，
// 所以用 Info.plist 的 LSEnvironment 注入这个 dylib 就能接管它自己的 NSStatusItem：
//   LSEnvironment.DYLD_INSERT_LIBRARIES = @executable_path/../Resources/runtime/bin/MenuIcon.dylib
//
// 做三件事：
//   1. 拦截 +[NSStatusBar statusItemWithLength:] 拿到主 App 那个 item（不改它的创建逻辑）
//   2. 按 /api/state 的六态重画 button.image（左键行为仍交给主 App 原来的 statusClicked:）
//   3. 右键弹自己的 NSMenu —— 菜单贴在图钉下方，音效开关也在这里

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
// 全局快捷键走 Carbon 的 RegisterEventHotKey：这是系统里唯一「不管当前前台是谁
// 都能收到」的注册方式（NSEvent 全局监听要么需要辅助功能授权、要么只能拿到
// 别的 App 的按键但不能吞掉）。Carbon 只用来注册热键，不涉及任何 deprecated
// 窗口 API。
#import <Carbon/Carbon.h>

// NSStatusItem 的 popUpMenu: 在 SDK 里被标成 deprecated，但仍在，且是唯一能让菜单
// 贴着图钉弹出的入口（菜单要跟着 status item 的位置走，不能自己算屏幕坐标）。
@interface NSStatusItem (MIPop)
- (void)popUpMenu:(NSMenu *)menu;
@end

static NSStatusItem *gItem = nil;
static NSStatusBarButton *gButton = nil;
static BOOL gAttached = NO;
static NSImage *gOrigImage = nil;

// 主 App 自己也有一套菜单栏图标刷新（它有自己的定时器，会直接把
// button.image 换成它那张白色 template 图）。我们画好蓝柱之后，它下一次
// setImage: 就把蓝柱盖回白的 —— 屏幕上就是「识别过程中闪一下白」。
// 录屏实测：4 秒监听里闪 5 次，每次 1~3 帧（每帧 37ms），闪的正是白色五柱。
// 所以把 NSStatusBarButton 的 setImage: 截下来，只放行我们自己的写入。
static BOOL gSelfSetImage = NO;
static IMP gOrigSetImage = NULL;
static __weak id gOrigTarget = nil;
static SEL gOrigAction = NULL;
static IMP gOrigStatusItem = NULL;

// 定义在下面（注册热键需要 actListen，而 actListen 又定义在更后面）。
static void miHotKeyApply(NSString *combo);

// 定义在 HUD 那一节（actListen 在它前面就要用）。
static void miHUDShowFor(NSTimeInterval seconds);
static void miHUDHide(void);
static void miPopoverShow(void);
// 横幅的手动显示状态：挂在这里，miHUDPoll 与 actListen 都要看。
static BOOL gHUDShownByUs = NO;
static BOOL gHUDListenActive = NO;
static NSInteger gHUDGen = 0;

static NSTimer *gFrameTimer = nil;
static NSTimer *gPollTimer = nil;
static NSMenu *gMenu = nil;

// ---------------------------------------------------------------- 状态

typedef NS_ENUM(NSInteger, MIState) {
    MIStateIdle = 0, MIStateListening, MIStateLoading,
    MIStateMatched, MIStateDone, MIStateFailed
};

static MIState gState = MIStateIdle;
static CFTimeInterval gStateAt = 0;
static CFTimeInterval gHoldUntil = 0;
static BOOL gSeeded = NO;
static BOOL gOffline = NO;
static BOOL gSoundOn = YES;
// 音效开关的「在途」标记：点菜单是乐观改本地，POST 回来之前不能再让轮询
// 拿后端那份旧值把勾盖回去 —— 那正是「勾了又弹回没勾」的成因。
static BOOL gSoundPending = NO;
static NSString *gLastEntryId = @"";
static NSInteger gPort = 0;
static NSString *gToken = @"";
static CFTimeInterval gListenStartedAt = 0;

// 上一轮 listen 结束的时刻。两轮之间后端会把 listening 翻成 false，
// 而菜单栏 1.2 秒才轮询一次 —— 只要这一拍落在空档里，图标就画成一张
// 完整的白色待机图，屏幕上就是「识别过程中闪一下白」（录屏实测 5 次，
// 每次 1~3 帧）。所以「回到待机」要等 listening 连续 false 一小段时间，
// 短于这个窗口的停顿只当成轮次之间的换气，不动图标。
static CFTimeInterval gListenEndAt = 0;
static const CFTimeInterval kIdleDebounce = 1.6;
static NSInteger gListenSeconds = 10;

// 1.9.16：识别轮次不一定能被 1.2 秒一次的轮询"看见"。
// 用户报的是「第一次识别菜单栏有动画，第二三及之后没有」—— 屏幕取证做了 8 轮
// 都没复现，说明不是状态机画错，而是**这一轮压根没被采样到**：只要 listening
// 的窗口整个落在两次轮询之间的缝里，applyPoll 就一次也看不到 true，图标保持
// 白色静止，看起来就是"没动画"。所以两层兜底：
//   1) 见过 listening 就领一份 2.5 秒的租约，租约期内绝不回待机（轮次之间不闪白）；
//   2) 租约期内把轮询提速到 0.4 秒，任何长过 0.4 秒的轮次都必然被抓到。
static BOOL gWasListening = NO;
static CFTimeInterval gListenLeaseUntil = 0;
static const CFTimeInterval kListenLease = 2.5;

static const CGFloat kRatio[5] = {0.3975, 0.6894, 1.0, 0.6894, 0.3975};

// 只有 MUSICID_MENU_DEBUG=1 时才写 /tmp/menuicon.log（正式包默认静默）
static void miLog(NSString *fmt, ...) {
    if (!getenv("MUSICID_MENU_DEBUG")) return;
    va_list ap;
    va_start(ap, fmt);
    NSString *s = [[NSString alloc] initWithFormat:fmt arguments:ap];
    va_end(ap);
    FILE *fp = fopen("/tmp/menuicon.log", "a");
    if (!fp) return;
    fprintf(fp, "%s\n", [s UTF8String]);
    fclose(fp);
}

static NSString *handshakePath(void) {
    return [NSHomeDirectory() stringByAppendingPathComponent:@".dsh/music-id/desktop-server.json"];
}

static void applyPoll(NSDictionary *st);

static void reloadHandshake(void) {
    NSData *data = [NSData dataWithContentsOfFile:handshakePath()];
    if (!data) { gPort = 0; gToken = @""; return; }
    NSDictionary *hs = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if ([hs isKindOfClass:[NSDictionary class]]) {
        gPort = [hs[@"port"] integerValue];
        gToken = [hs[@"token"] isKindOfClass:[NSString class]] ? hs[@"token"] : @"";
    }
}

// ---------------------------------------------------------------- HTTP

static NSDictionary *miRequest(NSString *path, NSString *method, NSString *body) {
    if (gPort == 0) reloadHandshake();
    if (gPort == 0) return nil;
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)gPort, path]];
    if (!url) return nil;
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.timeoutInterval = 0.45;
    req.HTTPMethod = method;
    [req setValue:gToken forHTTPHeaderField:@"x-token"];
    if (body) {
        [req setValue:@"application/json" forHTTPHeaderField:@"content-type"];
        req.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
    }
    __block NSDictionary *out = nil;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [[[NSURLSession sharedSession] dataTaskWithRequest:req
                                    completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {
        if (d) {
            id obj = [NSJSONSerialization JSONObjectWithData:d options:0 error:NULL];
            if ([obj isKindOfClass:[NSDictionary class]]) out = obj;
        }
        dispatch_semaphore_signal(sem);
    }] resume];
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.9 * NSEC_PER_SEC)));
    return out;
}

// miRequest 是同步的（0.9s 上限），只能用在后台线程或者「等不到也无所谓」的地方。
// 菜单项点击发生在主线程上，同步等一次 HTTP 会让菜单僵住 —— 所以要一个
// 回调版本：请求发出去立刻返回，结果回到主线程再处理（回滚 / 正勾）。
static void miRequestAsync(NSString *path, NSString *method, NSString *body,
                           void (^done)(NSDictionary *r)) {
    if (gPort == 0) reloadHandshake();
    if (gPort == 0) { if (done) done(nil); return; }
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)gPort, path]];
    if (!url) { if (done) done(nil); return; }
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.timeoutInterval = 4.0;
    req.HTTPMethod = method;
    [req setValue:gToken forHTTPHeaderField:@"x-token"];
    if (body) {
        [req setValue:@"application/json" forHTTPHeaderField:@"content-type"];
        req.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
    }
    [[[NSURLSession sharedSession] dataTaskWithRequest:req
                                    completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {
        NSDictionary *out = nil;
        if (d) {
            id obj = [NSJSONSerialization JSONObjectWithData:d options:0 error:NULL];
            if ([obj isKindOfClass:[NSDictionary class]]) out = obj;
        }
        dispatch_async(dispatch_get_main_queue(), ^{ if (done) done(out); });
    }] resume];
}

// ---------------------------------------------------------------- 画图

// 只允许我们从这里写 button.image。主 App 那套定时刷新（白色 template 图）
// 一律丢掉，否则识别中每隔一两秒就被盖回白色 —— 就是用户看到的「闪白」。
static void miSetIcon(NSImage *img) {
    if (!gButton) return;
    gSelfSetImage = YES;
    gButton.image = img;
    gSelfSetImage = NO;
}

static CGFloat statePhase(MIState s, CGFloat t, int i) {
    switch (s) {
        case MIStateIdle:
            // 1.9.11：待机完全不动。以前这里有一个 ±5.5% 的慢呼吸，看起来像
            // 图标在「喘气」，而它的语义是「一切都停着」。静止就用静态图，
            // 一帧都不用重画（见下面帧率分档里的 gap = 1.0）。
            return 1.0;
        case MIStateListening: {
            // 2.0：光带扫过。
            // 柱子的几何一根都不动 —— 全部停在各自的设计高度上（返回 1.0），
            // 变化只发生在**亮度**上：一道光从最左扫到最右。
            //
            // 为什么放弃位移方案：上一版（1.90 rad/s 的慢行波）已经把每帧位移压到
            // 0.5px、顶边 alpha 也实测恒为 227，但 26px 高、5 根柱的可动范围只有
            // 3~6px，20fps 下就是 6 个离散高度在慢慢跳格，人眼仍读成「蹦」。
            // 位移这条路的分辨率不够，不是参数问题。
            // 亮度是连续量（每根柱独立 0~1），不会有量化台阶，也不需要抗锯齿。
            // 三角波让光带匀速来回扫，周期约 2.2 秒，比正弦更容易被读成「扫过」。
            return 1.0;
        }
        case MIStateLoading: {
            CGFloat p = fmod(t * 1.5 - i * 0.13 + 4.0, 1.0);
            CGFloat tri = p < 0.5 ? p * 2 : (1 - p) * 2;
            return 0.40 + 0.58 * tri;
        }
        case MIStateMatched: {
            CGFloat d = i * 0.055;
            CGFloat st = t - d;
            if (st <= 0) return 0.52;
            CGFloat w = 2 * M_PI / 2.15;
            CGFloat x = 0.52 + 0.48 * (1 - exp(-0.30 * w * st) * cos(w * sqrt(1 - 0.09) * st));
            return x;
        }
        case MIStateDone:
            return 1.0;
        case MIStateFailed:
        default: {
            CGFloat amp = 0.10 * exp(-t * 6.0);
            CGFloat v = (i % 2 ? -1 : 1) * sin(t * 62.0) * amp;
            return 0.85 + v;
        }
    }
}

// 光带扫过的位置：t 时刻第 i 根柱应被点亮多少（0~1）。
// 一道约 1.6 根柱宽的光，从最左匀速扫到最右再回来（三角波，周期 2.2 秒）。
// 亮度是连续量，不存在「高度只有 6 个离散像素」那种量化，所以 26px 的图标里
// 也读得出方向感 —— 这是它比位移行波强的地方。两端各留一拍（三角波在 0 和 4
// 位置停一下），光带不会突然折返得很生硬。
static CGFloat stateBeam(CGFloat t, int i) {
    const CGFloat period = 2.2;
    CGFloat p = fmod(t / period, 1.0);
    if (p < 0) p += 1.0;
    CGFloat tri = p < 0.5 ? p * 2.0 : (2.0 - p * 2.0);   // 0 → 1 → 0
    CGFloat center = tri * 4.0;                          // 五根柱的坐标 0..4
    CGFloat d = fabs(center - (CGFloat)i);
    CGFloat sigma = 0.62;
    return exp(-(d * d) / (2.0 * sigma * sigma));
}

static NSColor *stateTint(MIState s) {
    // 1.9.11：绿色那一档删掉了。识别成功不再用「变绿 + 打勾」表达 ——
    // 它只是一个瞬间，不是一个要留住的状态。命中时蓝柱弹一下、响一声，
    // 然后回到白色静止，比一个常驻的绿勾安静得多，也更像系统本身的东西。
    if (s == MIStateFailed) return [NSColor colorWithSRGBRed:0.878 green:0.192 blue:0.192 alpha:1.0];
    if (s == MIStateMatched) return [NSColor colorWithSRGBRed:0.243 green:0.553 blue:1.0 alpha:1.0];
    return [NSColor colorWithSRGBRed:0.243 green:0.478 blue:0.965 alpha:1.0];
}

// 22x18 pt 的位图（@2x = 44x36）。三条硬性约束，全都踩过坑：
//   1. 不能用 lockFocus：它产出 NSCGImageSnapshotRep，没有 representationUsingType:，
//      我们随后 dump PNG 会抛 NSInvalidArgumentException → SIGABRT。
//   2. 必须显式建 NSBitmapImageRep + NSGraphicsContext，颜色走 NSColor/NSGradient。
//      在 bitmap 的 CGContext 里塞 nsColor.CGColor 会画成纯黑。
//   3. 只能在主线程调用。
//
// 造型取自 v3.mp4 的 logo 规范：菜单栏里只保留「五根柱子」本身，
// 不要那块圆角渐变底板 —— 菜单栏里一块彩色方块太抢眼，柱子才是识别符号。
//   · 待机 / 已完成：纯白柱，且完全静止。用 template 交给系统染色，
//     深色栏里发白、浅色栏里自动转黑。
//   · 听取中 / 正在认 / 命中：蓝色柱（上浅下深，视频里 listening 那格的感觉）。
//   · 失败：红柱，抖一下就定住。
//
// 1.9.11 的取舍：成功的颜色只出现一瞬再退回白色。图标是常驻的，
// 一个一直亮着的绿勾会让菜单栏永远停在一个「刚刚发生」的表情上。
static NSImage *miIcon(MIState s, CGFloat t) {
    const NSInteger pw = 44, ph = 36;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:pw pixelsHigh:ph
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    if (!rep) return nil;

    NSGraphicsContext *gc = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    if (!gc) return nil;
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:gc];

    BOOL mono = (s == MIStateIdle || s == MIStateDone);
    NSColor *top = mono ? [NSColor whiteColor] : stateTint(s);
    NSColor *bottom = top;
    if (!mono && s != MIStateFailed) {
        // 上浅下深：和视频里 listening 那格的蓝一致
        bottom = [NSColor colorWithSRGBRed:0.16 green:0.34 blue:0.95 alpha:1.0];
    }

    // 柱宽/间距/柱高全部按 v3.mp4 的比例算（视频 logo 96px 宽：柱 7、间距 19、最高 50）。
    // 菜单栏图标高 18pt，画到 13pt 高、约 21.6pt 宽，正好落在 22pt 的槽位里。
    //
    // 1.9.14：几何全部落到整数像素上。这是「图标一直在抽」的真正根因 ——
    // 之前 barW = 26*7/50 = 3.64、pitch = 26*17/50 = 8.84、x0 = 2.5，柱高又是
    // 26*ratio*phase() 这种小数，于是每一帧重绘时矩形的上下边都落在不同的
    // **次像素**位置上，AppKit 抗锯齿给出的顶边灰度在 106~255 之间来回跳。
    // 波形本身是平滑的（0.5px/帧），抖的只是抗锯齿 —— 人眼在 26px 高的图标里
    // 读到的就是边缘在闪，所以改角速度、改波形都没用。
    // 用 pixprobe 逐帧导出 44x36 位图实测：小数几何下顶边首行 alpha 有 149 级
    // 跳变；整数几何下恒为 227，一级都不跳。
    const CGFloat maxH = 26.0;            // 13pt
    const CGFloat barW = 4.0;             // 2pt，整数
    const CGFloat pitch = 9.0;            // 4.5pt，整数
    const CGFloat totalW = barW + pitch * 4;
    const CGFloat x0 = round((pw - totalW) / 2.0);   // 取整，别留 .5
    const CGFloat midY = ph / 2.0;

    for (int i = 0; i < 5; i++) {
        CGFloat h = maxH * kRatio[i] * statePhase(s, t, i);
        // 1.9.12：钳位从 barW*1.6 收到 barW*1.2。原来那条线（2.91pt）比外侧两柱的
        // 最低值（26 * 0.3975 * 0.55 = 5.68px = 2.84pt）还高，外侧两柱在 1/3 个周期里
        // 被压成一条平线、明明在动却看不出来；收到 1.2 之后五根都能动到底。
        if (h < barW * 1.2) h = barW * 1.2;   // 太矮会缩成一个点
        // 高度和纵向位置都取整：水平边落在整像素上，圆角由 2px 半径切，
        // 顶/底再不会有半透明的抗锯齿行在逐帧变化。
        h = round(h);
        CGFloat bx = round(x0 + i * pitch);
        CGFloat by = round(midY - h / 2.0);
        NSRect r = NSMakeRect(bx, by, barW, h);
        NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:r xRadius:barW / 2.0 yRadius:barW / 2.0];

        // 听取中：几何不动，只让一道光扫过。底亮度 0.42，光带峰值补到 1.0 ——
        // 对比度留在 0.42~1.0 之间，既能看出「哪根被照到」，又不会让没被照到的
        // 柱子暗到看不见（菜单栏底色差异很大，太暗会直接消失）。
        CGFloat alpha = 1.0;
        if (s == MIStateListening) {
            alpha = 0.42 + 0.58 * stateBeam(t, i);
        }
        NSColor *fillTop = [top colorWithAlphaComponent:top.alphaComponent * alpha];
        NSColor *fillBottom = [bottom colorWithAlphaComponent:bottom.alphaComponent * alpha];

        if (top == bottom) {
            [fillTop setFill];
            [path fill];
        } else {
            NSGradient *g = [[NSGradient alloc] initWithStartingColor:fillBottom endingColor:fillTop];
            [g drawInBezierPath:path angle:90];
        }
    }

    [NSGraphicsContext restoreGraphicsState];

    NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(22, 18)];
    [img addRepresentation:rep];
    // 待机是纯白柱，交给系统当 template 染色；其余状态是彩色，必须关掉 template。
    img.template = mono;
    return img;
}

// ---------------------------------------------------------------- 状态机

static BOOL miLaidOut(void);

// MUSICID_MENU_DUMPALL=<dir>：把每一帧图标位图都落盘，用来逐帧量边缘灰度。
// 「图标一直在抽」这类问题只能靠位图取证 —— 屏幕截图是合成后的结果，菜单栏底下
// 还有一层毛玻璃，量出来的灰度被背景稀释，看不出抗锯齿到底在不在跳。
static void miDumpFrame(NSImage *img) {
    const char *dirEnv = getenv("MUSICID_MENU_DUMPALL");
    if (!dirEnv || !img) return;
    id rep = [img representations].firstObject;
    if (![rep isKindOfClass:[NSBitmapImageRep class]]) return;
    NSData *png = [(NSBitmapImageRep *)rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    NSString *dir = [NSString stringWithUTF8String:dirEnv];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    static int seq = 0;
    [png writeToFile:[dir stringByAppendingPathComponent:
                      [NSString stringWithFormat:@"d%03d.png", seq++]] atomically:YES];
}

static void applyState(void) {
    if (!gButton) return;
    // 布局没完成前不画：见 miLaidOut() 注释。
    if (!miLaidOut()) return;
    CGFloat t = CACurrentMediaTime() - gStateAt;

    // 调试用：MUSICID_MENU_FORCE=idle|listening|loading|matched|done|failed
    // 直接把图标钉在某个状态，方便截图验收（不传则走真实后端状态）。
    {
        static int forced = -1;
        static BOOL looked = NO;
        if (!looked) {
            looked = YES;
            const char *e = getenv("MUSICID_MENU_FORCE");
            if (e) {
                NSString *k = [NSString stringWithUTF8String:e];
                NSArray *names = @[@"idle", @"listening", @"loading", @"matched", @"done", @"failed"];
                NSUInteger at = [names indexOfObject:k];
                if (at != NSNotFound) forced = (int)at;
                miLog(@"force=%@ -> %d", k, forced);
            }
        }
        if (forced >= 0) {
            static CGFloat forceAt = 0;
            static int cur = -1;
            if (cur != forced) { cur = forced; forceAt = CACurrentMediaTime(); }
            NSImage *fimg = miIcon((MIState)forced, CACurrentMediaTime() - forceAt);
            miDumpFrame(fimg);
            miSetIcon(fimg);
            gButton.toolTip = @"AuditID · 调试";
            return;
        }
    }

    MIState s = gState;
    if (gOffline) {
        s = MIStateIdle;
    } else if (gHoldUntil > CACurrentMediaTime()) {
        s = gState;
    }

    // 重绘分档：静止态不需要 20fps。
    // 每一帧都要新建一份 44x36 的位图、包成 NSImage、塞进 status item 的按钮，
    // AppKit 随后还要合成一次；20fps 常驻下来是 14~18% CPU，对菜单栏一颗
    // 常驻图标太重了。按状态分档，静止的直接降到 1s 一次兜底。
    static CFTimeInterval nextAt = 0;
    static MIState lastS = (MIState)-1;
    CFTimeInterval nowT = CACurrentMediaTime();
    // 2.0：听取中从 20fps 提到 30fps。光带是亮度变化，30fps 下扫过更顺；
    // 每帧只是 5 个圆角矩形 + 一条 NSGradient，比原来位移方案的位图开销没变。
    CGFloat gap = (s == MIStateListening) ? (1.0 / 30.0) : (1.0 / 20.0);
    if (s == MIStateDone) {
        gap = 1.0;                                  // 完全静止
    } else if (s == MIStateIdle) {
        gap = 1.0;                                  // 待机是完全静止的静态图
    } else if (s == MIStateFailed && t > 1.2) {
        gap = 1.0;                                  // 抖动 1s 之后也定住了
    }
    if (s == lastS && nowT < nextAt) return;
    lastS = s;
    nextAt = nowT + gap;

    NSImage *img = miIcon(s, t);
    miSetIcon(img);
    if (img == nil) miLog(@"icon nil for state %ld", (long)s);
    miDumpFrame(img);
    if (getenv("MUSICID_MENU_DEBUG")) {
        static int dumped = 0;
        if (dumped < 2) {
            dumped++;
            NSBitmapImageRep *rep = (NSBitmapImageRep *)[img representations].firstObject;
            NSData *png = nil;
            if (rep && [rep isKindOfClass:[NSBitmapImageRep class]]) {
                png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                [png writeToFile:@"/tmp/menuicon.png" atomically:YES];
            }
            NSWindow *w = gButton.window;
            miLog(@"dump: rep=%@ px=%ldx%ld png=%lu winFrame=%@ screen=%@",
                  rep ? NSStringFromClass([rep class]) : @"nil",
                  (long)rep.pixelsWide, (long)rep.pixelsHigh, (unsigned long)png.length,
                  w ? NSStringFromRect(w.frame) : @"nil",
                  w.screen ? NSStringFromRect(w.screen.frame) : @"nil");
        }
    }
    gButton.toolTip = gOffline ? @"AuditID · 未运行" : @"AuditID";
    if (getenv("MUSICID_MENU_DEBUG")) {
        static int n = 0;
        if ((n++ % 20) == 0) {
            NSWindow *w = gButton.window;
            miLog(@"tick state=%ld win=%@ vis=%d", (long)s,
                  w ? NSStringFromRect(w.frame) : @"nil", gItem.isVisible);
        }
    }
}

static void setState(MIState s) {
    gState = s;
    gStateAt = CACurrentMediaTime();
    applyState();
}

// ---------------------------------------------------------------- 音效
// 只有「结果」有声音：识别到一首 / 这一轮没结果。下载那两声不在这里 ——
// 这个 dylib 只看得到识别状态，看不到下载；反过来面板也看不到识别结果。
// 两边各管自己那一半，谁也不重复播。
//
// wav 放在 runtime/desktop/ui/sfx/：面板页面用同一个目录（相对的 sfx/xxx.wav），
// 一份文件两边共用，不复制。
static NSMutableArray *gPlaying = nil;

static void miPlay(NSString *name) {
    miLog(@"play %@ soundOn=%d", name, gSoundOn);
    if (!gSoundOn) return;
    NSString *base = [NSBundle mainBundle].resourcePath;
    if (!base) return;
    NSString *path = [[base stringByAppendingPathComponent:@"runtime/desktop/ui/sfx"]
                      stringByAppendingPathComponent:[name stringByAppendingString:@".wav"]];
    NSSound *snd = [[NSSound alloc] initWithContentsOfFile:path byReference:YES];
    if (!snd) { miLog(@"sfx missing: %@", path); return; }
    if (!gPlaying) gPlaying = [NSMutableArray array];
    // NSSound 播完自己就停了，但对象不能在我们手里先死掉，所以留一个短队列。
    [gPlaying addObject:snd];
    while (gPlaying.count > 4) [gPlaying removeObjectAtIndex:0];
    [snd play];
}

// 网络请求必须在后台，绘图必须在主线程：AppKit 的 NSImage lockFocus 一旦
// 在别的队列被调用就直接 abort()（实测崩溃 SIGABRT + NSInvalidArgumentException）。
static void pollAsync(void) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        NSDictionary *st = miRequest(@"/api/state", @"GET", nil);
        dispatch_async(dispatch_get_main_queue(), ^{ applyPoll(st); });
    });
}

static void applyPoll(NSDictionary *st) {
    if (!st) {
        if (!gOffline) { gOffline = YES; gSeeded = NO; setState(MIStateIdle); }
        return;
    }
    gOffline = NO;
    // 请求在途时先不采信后端那份（它还是改之前的值）。
    if (!gSoundPending && st[@"sound"] != nil) gSoundOn = [st[@"sound"] boolValue];
    NSNumber *secs = st[@"seconds"];
    if ([secs isKindOfClass:[NSNumber class]]) gListenSeconds = [secs integerValue];
    // 快捷键只认后端那一份：面板里改完 → 下一拍（≤0.4 秒）就换成新组合。
    id hk = st[@"hotkey"];
    if ([hk isKindOfClass:[NSString class]]) miHotKeyApply((NSString *)hk);

    BOOL listening = [st[@"listening"] boolValue];
    NSArray *hist = st[@"history"];
    NSString *topId = @"";
    if ([hist isKindOfClass:[NSArray class]] && hist.count > 0) {
        id top = hist[0];
        if ([top isKindOfClass:[NSDictionary class]]) {
            id ident = top[@"id"];
            if ([ident isKindOfClass:[NSString class]]) topId = ident;
            else if (ident) topId = [ident description];
        }
    }

    if (!gSeeded) {
        // 首次连上后端时列表里已有的历史不是「刚识别到」，只当基线
        gSeeded = YES;
        gLastEntryId = topId;
        setState(MIStateIdle);
        return;
    }

    if (listening) {
        gListenEndAt = 0;                     // 又开始了：清掉「刚才停过」的计时
        gWasListening = YES;
        // 不管识别是谁发起的（菜单栏、全局快捷键、还是面板里那个按钮），
        // 只要后端说「在听」，横幅就该在屏幕上。主 App 自己不显示它
        // （实测窗口全程停在屏幕外），所以这里统一兜住。
        if (!gHUDListenActive) {
            gHUDListenActive = YES;
            miHUDShowFor((NSTimeInterval)(gListenSeconds + 3));
        } else {
            miHUDShowFor(1.5);
        }
        // 见过一次 listening 就续租：租约期内不回待机（轮次之间不闪白），
        // 同时让轮询保持 0.4 秒的高频（见 miBoot 里的 gPollTimer）。
        gListenLeaseUntil = CACurrentMediaTime() + kListenLease;
        if (gListenStartedAt == 0) gListenStartedAt = CACurrentMediaTime();
        if (gState != MIStateListening && gState != MIStateLoading) setState(MIStateListening);
        if (CACurrentMediaTime() - gListenStartedAt > gListenSeconds + 1.5) {
            if (gState != MIStateLoading) setState(MIStateLoading);
        }
        return;
    }
    gListenStartedAt = 0;

    if (topId.length && ![topId isEqualToString:gLastEntryId]) {
        gLastEntryId = topId;
        id top = hist[0];
        BOOL silent = NO;
        NSArray *songs = nil;
        if ([top isKindOfClass:[NSDictionary class]]) {
            silent = [top[@"silent"] boolValue];
            songs = top[@"songs"];
        }
        BOOL hasSongs = [songs isKindOfClass:[NSArray class]] && songs.count > 0;
        if (silent || !hasSongs) {
            setState(MIStateFailed);
            miPlay(@"empty");
            // 以前红色抖完还要挂 5 秒，菜单栏里一颗红图标杵那么久像报警。
            // 1.5 秒足够让人看见「这轮没听着」，之后回到静止的白柱。
            gHoldUntil = CACurrentMediaTime() + 1.5;
            gHUDListenActive = NO;
            miHUDHide();
        } else {
            setState(MIStateMatched);
            miPlay(@"found");
            // 蓝色弹起 + 一声上行 —— 这是整套反馈的全部。1.2 秒后回到白色静止，
            // 不再有绿色那一档（见 stateTint 上的注释）。
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.2 * NSEC_PER_SEC)),
                           dispatch_get_main_queue(), ^{
                if (gState == MIStateMatched) setState(MIStateDone);
            });
            gHoldUntil = CACurrentMediaTime() + 3.0;
            // 识别成功就把面板摊开：用户多半在别的窗口里，不该再让他自己点图标。
            miPopoverShow();
        }
        // 出结果了，横幅让位给面板
        gHUDListenActive = NO;
        miHUDHide();
        return;
    }

    if (gHoldUntil > CACurrentMediaTime()) {
        // 红色/蓝色还在展示中：把去抖的计时清零，等展示结束再重新开始数。
        // 否则「保持 1.5 秒」和「去抖 1.6 秒」几乎同时到期，只压住 0.1 秒，
        // 下一轮还没起来就又闪一帧白。
        gListenEndAt = 0;
        return;
    }

    // 回待机前的去抖：见 kIdleDebounce 上的注释。
    // 记的是「第一次看到 listening=false 的时刻」，1.2 秒一次的轮询会在
    // 四个轮次边界上都看到 false（每轮之间前端要 await refresh() 再拉下一轮），
    // 每次都不足 1.6 秒，于是图标一直留在蓝/红，不再闪白。
    CFTimeInterval nowIdle = CACurrentMediaTime();
    if (gListenEndAt == 0) gListenEndAt = nowIdle;
    // 去抖窗口和 listening 租约取更晚的那个：租约没到期就一律不回待机。
    // 这条正是「第二次之后没动画」的兜底 —— 即使某一轮的时间窗整段落在
    // 两次轮询之间、我们一次都没看到 true，租约也已经由上一轮续上了。
    CFTimeInterval backToIdleAt = gListenEndAt + kIdleDebounce;
    if (gListenLeaseUntil > backToIdleAt) backToIdleAt = gListenLeaseUntil;
    if (backToIdleAt > nowIdle) return;

    if (gState != MIStateIdle) setState(MIStateIdle);
}

// ---------------------------------------------------------------- 菜单

static void actListen(id _) {
    miRequest(@"/api/listen", @"POST",
              [NSString stringWithFormat:@"{\"seconds\":%ld}", (long)MIN(20, MAX(6, gListenSeconds))]);
    // 横幅的显示统一由 applyPoll 的 listening 分支负责（面板按钮那条路也要有），
    // 这里提前摆一次，省掉最多 0.4 秒的空窗。
    gHUDListenActive = YES;
    miHUDShowFor((NSTimeInterval)(gListenSeconds + 3));
}

static void actOpen(id _) {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:@"/Applications/AuditID.app"]];
}

// 勾一下立刻翻转本地状态（下次弹菜单就是新勾），POST 回来再以服务端为准；
// 失败就翻回去。老写法只改本地、不等结果、也不回滚，快速再开一次菜单
// 就会看到「刚刚明明勾上了，怎么又空着」。
static void actSound(id _) {
    BOOL want = !gSoundOn;
    gSoundOn = want;
    gSoundPending = YES;
    miRequestAsync(@"/api/sfx", @"POST",
                   [NSString stringWithFormat:@"{\"enabled\":%@}", want ? @"true" : @"false"],
                   ^(NSDictionary *r) {
        gSoundPending = NO;
        BOOL ok = r && [r[@"ok"] boolValue];
        if (ok && r[@"sound"] != nil) gSoundOn = [r[@"sound"] boolValue];
        else gSoundOn = !want;          // 没写成 → 回滚到原来的勾
        miLog(@"sfx ok=%d sound=%d", ok, gSoundOn);
    });
}

// ---------------------------------------------------------------- 全局快捷键
//
// 用户可以在面板里改键；这里只负责「把字符串变成一次注册」。字符串格式由
// 服务端 normalizeHotkey 统一（ctrl+alt+shift+meta 小写 + 一个主键），
// 双方按同一套规则解析，免得两边各认一半。
//
// 注意：注册失败（别的 App 已经占了这个组合）不弹任何窗 —— 菜单栏常驻应用
// 随便弹窗是骚扰。只写日志，而且把菜单项的标题改成「全局快捷键（注册失败）」。

static EventHotKeyRef gHotKeyRef = NULL;
static NSString *gHotKey = nil;
static BOOL gHotKeyFailed = NO;

// 主键 → Carbon 虚拟键码。只列单字符与 F1..F12，够用且不会因为键位表
// 差异把用户的键盘映射搞错（US 布局的 Carbon 键码是物理位置，跟输入法无关）。
static UInt32 miKeyCodeFor(NSString *key) {
    static NSDictionary<NSString *, NSNumber *> *map = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        map = @{
            @"a": @(kVK_ANSI_A), @"b": @(kVK_ANSI_B), @"c": @(kVK_ANSI_C), @"d": @(kVK_ANSI_D),
            @"e": @(kVK_ANSI_E), @"f": @(kVK_ANSI_F), @"g": @(kVK_ANSI_G), @"h": @(kVK_ANSI_H),
            @"i": @(kVK_ANSI_I), @"j": @(kVK_ANSI_J), @"k": @(kVK_ANSI_K), @"l": @(kVK_ANSI_L),
            @"m": @(kVK_ANSI_M), @"n": @(kVK_ANSI_N), @"o": @(kVK_ANSI_O), @"p": @(kVK_ANSI_P),
            @"q": @(kVK_ANSI_Q), @"r": @(kVK_ANSI_R), @"s": @(kVK_ANSI_S), @"t": @(kVK_ANSI_T),
            @"u": @(kVK_ANSI_U), @"v": @(kVK_ANSI_V), @"w": @(kVK_ANSI_W), @"x": @(kVK_ANSI_X),
            @"y": @(kVK_ANSI_Y), @"z": @(kVK_ANSI_Z),
            @"0": @(kVK_ANSI_0), @"1": @(kVK_ANSI_1), @"2": @(kVK_ANSI_2), @"3": @(kVK_ANSI_3),
            @"4": @(kVK_ANSI_4), @"5": @(kVK_ANSI_5), @"6": @(kVK_ANSI_6), @"7": @(kVK_ANSI_7),
            @"8": @(kVK_ANSI_8), @"9": @(kVK_ANSI_9),
            @"f1": @(kVK_F1), @"f2": @(kVK_F2), @"f3": @(kVK_F3), @"f4": @(kVK_F4),
            @"f5": @(kVK_F5), @"f6": @(kVK_F6), @"f7": @(kVK_F7), @"f8": @(kVK_F8),
            @"f9": @(kVK_F9), @"f10": @(kVK_F10), @"f11": @(kVK_F11), @"f12": @(kVK_F12),
        };
    });
    NSNumber *code = map[key.lowercaseString];
    return code ? (UInt32)code.unsignedIntValue : UINT32_MAX;
}

static OSStatus miHotKeyHandler(EventHandlerCallRef _1, EventRef _2, void *userData) {
    // 热键回调在事件循环里，但 actListen 里要发网络请求、改画布：
    // 一律甩到主队列，别在 Carbon 回调栈里做 AppKit 操作。
    dispatch_async(dispatch_get_main_queue(), ^{ actListen(nil); });
    return noErr;
}

static void miHotKeyUnregister(void) {
    if (gHotKeyRef) { UnregisterEventHotKey(gHotKeyRef); gHotKeyRef = NULL; }
}

// 装/换一次热键。传 nil 或空串 = 只卸载。
static void miHotKeyApply(NSString *combo) {
    if (combo != nil && gHotKey != nil && [combo isEqualToString:gHotKey] && gHotKeyRef) return;
    miHotKeyUnregister();
    gHotKey = [combo copy];
    gHotKeyFailed = NO;
    if (!combo.length) return;

    UInt32 mods = 0;
    NSString *key = nil;
    for (NSString *part in [combo componentsSeparatedByString:@"+"]) {
        if ([part isEqualToString:@"ctrl"]) mods |= controlKey;
        else if ([part isEqualToString:@"alt"]) mods |= optionKey;
        else if ([part isEqualToString:@"shift"]) mods |= shiftKey;
        else if ([part isEqualToString:@"meta"]) mods |= cmdKey;
        else key = part;
    }
    UInt32 code = key ? miKeyCodeFor(key) : UINT32_MAX;
    if (code == UINT32_MAX) { gHotKeyFailed = YES; miLog(@"hotkey 不认识的键: %@", combo); return; }

    static EventHandlerRef handlerRef = NULL;
    if (!handlerRef) {
        EventTypeSpec spec = { kEventClassKeyboard, kEventHotKeyPressed };
        InstallEventHandler(GetApplicationEventTarget(), miHotKeyHandler, 1, &spec, NULL, &handlerRef);
    }
    EventHotKeyID hkId = { 'Auid', 1 };
    OSStatus err = RegisterEventHotKey(code, mods, hkId, GetApplicationEventTarget(), 0, &gHotKeyRef);
    if (err != noErr) {
        gHotKeyRef = NULL;
        gHotKeyFailed = YES;
        miLog(@"hotkey 注册失败 %@ err=%d（可能被别的 App 占了）", combo, (int)err);
    } else {
        miLog(@"hotkey 注册成功 %@", combo);
    }
}

// 把 "ctrl+alt+r" 画成 "⌃⌥R"：菜单标题里放符号比放单词短，也和系统里
// 其它快捷键的写法一致。
static NSString *miHotKeyDisplay(NSString *combo) {
    if (!combo.length) return @"";
    NSMutableString *out = [NSMutableString string];
    NSString *key = @"";
    for (NSString *part in [combo componentsSeparatedByString:@"+"]) {
        if ([part isEqualToString:@"ctrl"]) [out appendString:@"⌃"];
        else if ([part isEqualToString:@"alt"]) [out appendString:@"⌥"];
        else if ([part isEqualToString:@"shift"]) [out appendString:@"⇧"];
        else if ([part isEqualToString:@"meta"]) [out appendString:@"⌘"];
        else key = part;
    }
    [out appendString:key.uppercaseString];
    return out;
}

// ---------------------------------------------------------------- 快捷键录制窗
//
// 一个自己画的小面板：按一下组合键就记下来。用 local event monitor 而不是
// 子类化 NSView —— 窗口是 key window 时本地监听不需要任何辅助功能授权，
// 窗口一关就 remove，不会影响别的 App 收键。

@interface MIHotkeyPanel : NSPanel
@end

@implementation MIHotkeyPanel
// 无标题栏的辅助面板默认不肯当 key window，录制监听就收不到键。
- (BOOL)canBecomeKeyWindow { return YES; }
@end

static MIHotkeyPanel *gHkPanel = nil;
static NSTextField *gHkValue = nil;
static NSString *gHkDraft = nil;
static id gHkMonitor = nil;

// Carbon 键码反查：录制时拿 event.keyCode 换回 "r" 这种主键名。
static NSString *miKeyNameForCode(unsigned short code) {
    static NSDictionary<NSString *, NSNumber *> *map = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        map = @{
            @"a": @(kVK_ANSI_A), @"b": @(kVK_ANSI_B), @"c": @(kVK_ANSI_C), @"d": @(kVK_ANSI_D),
            @"e": @(kVK_ANSI_E), @"f": @(kVK_ANSI_F), @"g": @(kVK_ANSI_G), @"h": @(kVK_ANSI_H),
            @"i": @(kVK_ANSI_I), @"j": @(kVK_ANSI_J), @"k": @(kVK_ANSI_K), @"l": @(kVK_ANSI_L),
            @"m": @(kVK_ANSI_M), @"n": @(kVK_ANSI_N), @"o": @(kVK_ANSI_O), @"p": @(kVK_ANSI_P),
            @"q": @(kVK_ANSI_Q), @"r": @(kVK_ANSI_R), @"s": @(kVK_ANSI_S), @"t": @(kVK_ANSI_T),
            @"u": @(kVK_ANSI_U), @"v": @(kVK_ANSI_V), @"w": @(kVK_ANSI_W), @"x": @(kVK_ANSI_X),
            @"y": @(kVK_ANSI_Y), @"z": @(kVK_ANSI_Z),
            @"0": @(kVK_ANSI_0), @"1": @(kVK_ANSI_1), @"2": @(kVK_ANSI_2), @"3": @(kVK_ANSI_3),
            @"4": @(kVK_ANSI_4), @"5": @(kVK_ANSI_5), @"6": @(kVK_ANSI_6), @"7": @(kVK_ANSI_7),
            @"8": @(kVK_ANSI_8), @"9": @(kVK_ANSI_9),
            @"f1": @(kVK_F1), @"f2": @(kVK_F2), @"f3": @(kVK_F3), @"f4": @(kVK_F4),
            @"f5": @(kVK_F5), @"f6": @(kVK_F6), @"f7": @(kVK_F7), @"f8": @(kVK_F8),
            @"f9": @(kVK_F9), @"f10": @(kVK_F10), @"f11": @(kVK_F11), @"f12": @(kVK_F12),
        };
    });
    for (NSString *name in map) {
        if (map[name].unsignedIntValue == code) return name;
    }
    return nil;
}

static NSString *miComboFromEvent(NSEvent *ev) {
    NSString *key = miKeyNameForCode(ev.keyCode);
    if (!key) return nil;
    NSEventModifierFlags f = ev.modifierFlags;
    NSMutableArray<NSString *> *parts = [NSMutableArray array];
    if (f & NSEventModifierFlagControl) [parts addObject:@"ctrl"];
    if (f & NSEventModifierFlagOption)  [parts addObject:@"alt"];
    if (f & NSEventModifierFlagShift)   [parts addObject:@"shift"];
    if (f & NSEventModifierFlagCommand) [parts addObject:@"meta"];
    // 不带修饰键的单键会抢走正常打字，录制时直接不认（服务端也拒）。
    if (!parts.count) return nil;
    [parts addObject:key];
    return [parts componentsJoinedByString:@"+"];
}

static void miHotkeyClose(void) {
    if (gHkMonitor) { [NSEvent removeMonitor:gHkMonitor]; gHkMonitor = nil; }
    if (gHkPanel) { [gHkPanel orderOut:nil]; gHkPanel = nil; }
    gHkValue = nil;
    gHkDraft = nil;
}

static void miHotkeySave(void) {
    NSString *combo = gHkDraft ?: @"";
    miHotkeyClose();
    // 用 NSJSONSerialization 拼 body：手写转义在组合键里没有特殊字符，但
    // 少一个反斜杠就是一个编译错误，不如交给系统。
    NSData *payload = [NSJSONSerialization dataWithJSONObject:@{ @"hotkey": combo }
                                                     options:0
                                                       error:NULL];
    NSString *body = payload ? [[NSString alloc] initWithData:payload encoding:NSUTF8StringEncoding] : @"{}";
    miRequestAsync(@"/api/hotkey", @"POST", body,
                   ^(NSDictionary *r) {
        BOOL ok = r && [r[@"ok"] boolValue];
        miLog(@"hotkey save ok=%d combo=%@", ok, combo);
        // 成功与否都以轮询回来的那份为准：失败时后端保留旧值，界面会自己复原。
        if (ok && r[@"hotkey"] != nil) miHotKeyApply(r[@"hotkey"]);
    });
}

static void miHotkeyOpen(void) {
    if (gHkPanel) { [gHkPanel makeKeyAndOrderFront:nil]; return; }
    NSRect frame = NSMakeRect(0, 0, 380, 158);
    gHkPanel = [[MIHotkeyPanel alloc] initWithContentRect:frame
                                                styleMask:NSWindowStyleMaskTitled
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    gHkPanel.title = @"全局快捷键";
    gHkPanel.level = NSFloatingWindowLevel;
    gHkPanel.releasedWhenClosed = NO;
    [gHkPanel center];
    NSView *cv = gHkPanel.contentView;

    NSTextField *tip = [NSTextField labelWithString:@"按一下你想要的组合键（至少含一个修饰键）"];
    tip.font = [NSFont systemFontOfSize:12];
    tip.textColor = [NSColor secondaryLabelColor];
    tip.frame = NSMakeRect(24, 112, 332, 18);
    [cv addSubview:tip];

    gHkValue = [NSTextField labelWithString:gHotKey.length ? miHotKeyDisplay(gHotKey) : @"—"];
    gHkValue.font = [NSFont systemFontOfSize:30 weight:NSFontWeightSemibold];
    gHkValue.alignment = NSTextAlignmentCenter;
    gHkValue.frame = NSMakeRect(24, 62, 332, 42);
    [cv addSubview:gHkValue];

    NSButton *cancel = [NSButton buttonWithTitle:@"取消" target:nil action:nil];
    cancel.frame = NSMakeRect(268, 16, 88, 30);
    cancel.bezelStyle = NSBezelStyleRounded;
    cancel.target = (id)NSApp;
    cancel.action = @selector(miHotkeyCancel:);
    [cv addSubview:cancel];

    NSButton *save = [NSButton buttonWithTitle:@"保存" target:nil action:nil];
    save.frame = NSMakeRect(168, 16, 88, 30);
    save.bezelStyle = NSBezelStyleRounded;
    save.keyEquivalent = @"\r";
    save.target = (id)NSApp;
    save.action = @selector(miHotkeySaveAction:);
    [cv addSubview:save];

    // 录制：窗口在的时候才装监听，关掉立刻 remove。
    gHkMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                                       handler:^NSEvent *(NSEvent *ev) {
        if (!gHkPanel) return ev;
        if (ev.keyCode == kVK_Escape) { miHotkeyClose(); return nil; }
        NSString *combo = miComboFromEvent(ev);
        if (!combo) { NSBeep(); return nil; }
        gHkDraft = combo;
        gHkValue.stringValue = miHotKeyDisplay(combo);
        return nil;   // 吞掉，别让面板里的按钮去响应空格/回车
    }];

    [NSApp activateIgnoringOtherApps:YES];
    [gHkPanel makeKeyAndOrderFront:nil];
}

static void actHotkey(id _) { miHotkeyOpen(); }

static void actQuit(id _) {
    [NSApp terminate:nil];
}

// ---- 转发给主 App 自己的 AppDelegate ----
// 这些动作主 App 里本来就有（关于面板 / 自检 / 权限 / 登录项 / 重启），
// 直接把菜单项指过去，比自己再画一套窗口省事，行为也天然一致。
static BOOL miCallHost(SEL sel) {
    id t = gOrigTarget;
    if (!t || ![t respondsToSelector:sel]) {
        miLog(@"host action missing: %@", NSStringFromSelector(sel));
        return NO;
    }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [t performSelector:sel];
#pragma clang diagnostic pop
    return YES;
}

static void actAbout(id _)       { miCallHost(@selector(showAbout)); }
static void actDiagnostics(id _) { miCallHost(@selector(runDiagnostics)); }
static void actPermission(id _)  { miCallHost(@selector(askPermission)); }
static void actLogin(id _)       { miCallHost(@selector(toggleLogin)); }
static void actRelaunch(id _)    { miCallHost(@selector(relaunchSelf)); }

static BOOL miLoginOn(void) {
    NSString *p = [NSHomeDirectory() stringByAppendingPathComponent:
                   @"Library/LaunchAgents/com.papllion95.musicid.plist"];
    return [[NSFileManager defaultManager] fileExistsAtPath:p];
}

static NSMenuItem *miItem(NSString *title, SEL action, NSString *key) {
    NSMenuItem *it = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:key ?: @""];
    it.target = (id)NSApp;
    return it;
}

static void buildMenu(void) {
    gMenu = [[NSMenu alloc] initWithTitle:@"AuditID"];
    NSMenuItem *head = [[NSMenuItem alloc] initWithTitle:@"AuditID" action:nil keyEquivalent:@""];
    head.enabled = NO;
    [gMenu addItem:head];
    [gMenu addItem:[NSMenuItem separatorItem]];

    [gMenu addItem:miItem(@"打开面板", @selector(miOpen:), @"")];
    [gMenu addItem:miItem(@"立即识别", @selector(miListen:), @"l")];

    [gMenu addItem:[NSMenuItem separatorItem]];
    [gMenu addItem:miItem(@"运行自检…", @selector(miDiagnostics:), @"d")];
    [gMenu addItem:miItem(@"申请屏幕录制权限…", @selector(miPermission:), @"")];

    [gMenu addItem:[NSMenuItem separatorItem]];
    // 音效开关从面板挪到这里：面板顶部只留「开始识别」，开关放在菜单里更安静。
    [gMenu addItem:miItem(@"音效", @selector(miSound:), @"")];
    [gMenu addItem:miItem(@"全局快捷键…", @selector(miHotkey:), @"")];
    [gMenu addItem:miItem(@"登录时自动启动", @selector(miLogin:), @"")];

    [gMenu addItem:[NSMenuItem separatorItem]];
    [gMenu addItem:miItem(@"关于 AuditID", @selector(miAbout:), @"")];
    [gMenu addItem:miItem(@"重新启动", @selector(miRelaunch:), @"r")];

    [gMenu addItem:[NSMenuItem separatorItem]];
    [gMenu addItem:miItem(@"退出", @selector(miQuit:), @"q")];
}

@interface NSApplication (MIMenu)
- (void)miListen:(id)sender;
- (void)miOpen:(id)sender;
- (void)miSound:(id)sender;
- (void)miHotkey:(id)sender;
- (void)miHotkeySaveAction:(id)sender;
- (void)miHotkeyCancel:(id)sender;
- (void)miQuit:(id)sender;
- (void)miAbout:(id)sender;
- (void)miDiagnostics:(id)sender;
- (void)miPermission:(id)sender;
- (void)miLogin:(id)sender;
- (void)miRelaunch:(id)sender;
@end

@implementation NSApplication (MIMenu)
- (void)miListen:(id)sender { actListen(sender); }
- (void)miOpen:(id)sender { actOpen(sender); }
- (void)miSound:(id)sender { actSound(sender); }
- (void)miHotkey:(id)sender { actHotkey(sender); }
- (void)miHotkeySaveAction:(id)sender { miHotkeySave(); }
- (void)miHotkeyCancel:(id)sender { miHotkeyClose(); }
- (void)miQuit:(id)sender { actQuit(sender); }
- (void)miAbout:(id)sender { actAbout(sender); }
- (void)miDiagnostics:(id)sender { actDiagnostics(sender); }
- (void)miPermission:(id)sender { actPermission(sender); }
- (void)miLogin:(id)sender { actLogin(sender); }
- (void)miRelaunch:(id)sender { actRelaunch(sender); }
@end

// ---------------------------------------------------------------- 接管按钮

static void miClick(id self, SEL _cmd, id sender) {
    NSEvent *ev = [NSApp currentEvent];
    miLog(@"click: ev=%@ type=%ld", ev, ev ? (long)ev.type : -1);
    BOOL right = NO;
    if (ev) {
        NSEventType t = ev.type;
        if (t == NSEventTypeRightMouseUp || t == NSEventTypeRightMouseDown) right = YES;
        if (ev.modifierFlags & NSEventModifierFlagControl) right = YES;
    }
    if (right) {
        // 每次弹出前刷新勾选态：音效读后端，登录项读 LaunchAgents 里那份 plist。
        for (NSMenuItem *it in [gMenu itemArray]) {
            if ([it.title isEqualToString:@"音效"])
                it.state = gSoundOn ? NSControlStateValueOn : NSControlStateValueOff;
            else if ([it.title isEqualToString:@"登录时自动启动"])
                it.state = miLoginOn() ? NSControlStateValueOn : NSControlStateValueOff;
            else if ([it.title hasPrefix:@"全局快捷键"])
                it.title = [NSString stringWithFormat:@"全局快捷键  %@",
                            gHotKeyFailed ? @"（被占用）" : miHotKeyDisplay(gHotKey ?: @"")];
        }
        // popUpMenu: 已废弃且实测弹不出来；改用 popUpContextMenu:withEvent:forView:，
        // 它把菜单挂在按钮视图上 —— 菜单正好贴在图钉下方（这就是 ③ 要的效果）。
        NSMenu *menu = gMenu;
        NSView *view = gButton;
        NSEvent *event = ev ?: [NSEvent mouseEventWithType:NSEventTypeRightMouseUp
                                                  location:NSMakePoint(0, gButton.bounds.size.height)
                                             modifierFlags:0 timestamp:CACurrentMediaTime()
                                          windowNumber:gButton.window.windowNumber
                                               context:nil eventNumber:0 clickCount:1 pressure:0];
        [NSMenu popUpContextMenu:menu withEvent:event forView:view];
        return;
    }
    if (gOrigTarget && gOrigAction && [gOrigTarget respondsToSelector:gOrigAction]) {
        // 左键仍然回到主 App 自己的 statusClicked:（弹 popover）。
        [gOrigTarget performSelector:gOrigAction withObject:sender];
    }
}

// 系统给 status item 完成布局之前（NSStatusBarWindow 高度还是 0），一旦设置 image，
// 这个 item 就会永久停在 {{0,0},{38,0}} —— 菜单栏里根本看不到它，popover 也失去锚点
// 被丢到屏幕外（实测：连 setImage 一次就够毁掉它）。所以要等窗口高度 > 0 再碰 image。
static BOOL miLaidOut(void) {
    if (!gButton) return NO;
    NSWindow *w = gButton.window;
    if (!w) return NO;
    return w.frame.size.height > 1.0;
}

static void attach(void) {
    if (!gItem) { miLog(@"attach: no item"); return; }
    if (!gButton) gButton = gItem.button;
    if (!gButton) { miLog(@"attach: no button"); return; }
    if (!miLaidOut()) { miLog(@"attach: not laid out yet, defer"); return; }

    if (!gOrigImage) gOrigImage = gButton.image;
    if (!gOrigAction) {
        gOrigTarget = gButton.target;
        gOrigAction = gButton.action;
        gButton.target = (id)NSApp;
        gButton.action = @selector(miClickAction:);
        [gButton sendActionOn:(NSEventMaskLeftMouseUp | NSEventMaskRightMouseUp)];
    }
    applyState();
    NSWindow *win = gButton.window;
    NSRect inScreen = win ? [win convertRectToScreen:[gButton convertRect:gButton.bounds toView:nil]] : NSZeroRect;
    gAttached = YES;
    miLog(@"attach ok: item.visible=%d img=%@ len=%.1f win=%@ frame=%@ btnFrame=%@",
          gItem.isVisible, NSStringFromSize(gButton.image.size), gItem.length,
          win ? NSStringFromClass([win class]) : @"nil",
          NSStringFromRect(inScreen), NSStringFromRect(gButton.frame));
}

@interface NSApplication (MIClick)
- (void)miClickAction:(id)sender;
@end

@implementation NSApplication (MIClick)
- (void)miClickAction:(id)sender { miClick(NSApp, @selector(miClickAction:), sender); }
@end

// ---------------------------------------------------------------- 保住 popover

// 主 App 的 popover 是 .transient：用户一旦点到别的窗口（保存面板就是别的进程），
// 系统自动把它收起来 —— 用户看到的就是「选完文件夹，所有页面都消失了」。
// 抓到这个 popover，把行为改成 applicationDefined，它只在主 App 自己要求时才关。
static IMP gOrigShow = NULL;
static NSPopover *gPopover = nil;

static void miShowRelativeToRect(id self, SEL _cmd, NSRect rect, NSView *view, NSInteger edge) {
    ((void (*)(id, SEL, NSRect, NSView *, NSInteger))gOrigShow)(self, _cmd, rect, view, edge);
    if ([self isKindOfClass:[NSPopover class]]) {
        gPopover = (NSPopover *)self;
        // 1 = NSPopoverBehaviorApplicationDefined
        [gPopover setValue:@(1) forKey:@"behavior"];
    }
}

// 识别成功后主动把面板摊开。用户这时候很可能在别的 App 里，
// 让他再去菜单栏点一次图标才能看到结果说不过去。
static void miPopoverShow(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSStatusBarButton *btn = gButton;
        if (gPopover) {
            if (gPopover.isShown) return;                       // 已经开着，别关了重开
            if (btn && btn.window) {
                [gPopover showRelativeToRect:btn.bounds ofView:btn preferredEdge:NSRectEdgeMinY];
                return;
            }
        }
        // 还没抓到 popover 实例（本次运行从没打开过面板）：走主 App 自己的
        // 左键动作开一次，那一趟必然经过 miShowRelativeToRect，实例就拿到了。
        if (btn) miClick(NSApp, @selector(miClickAction:), btn);
    });
}

// ---------------------------------------------------------------- 入口

// 主 App 的白色图标从这条口子进来。放行我们自己那一次（gSelfSetImage），
// 其余一律吞掉 —— 菜单栏这颗图标从此只有一套画法。
static void miSetImage(id self, SEL _cmd, NSImage *img) {
    if (!gSelfSetImage) {
        miLog(@"host setImage blocked size=%@", img ? NSStringFromSize(img.size) : @"nil");
        return;
    }
    ((void (*)(id, SEL, NSImage *))gOrigSetImage)(self, _cmd, img);
}

static id miStatusItemWithLength(id self, SEL _cmd, CGFloat len) {
    id item = ((id (*)(id, SEL, CGFloat))gOrigStatusItem)(self, _cmd, len);
    if ([item isKindOfClass:[NSStatusItem class]]) {
        gItem = item;
        dispatch_async(dispatch_get_main_queue(), ^{ attach(); });
    }
    return item;
}

// LSEnvironment 注入会被子进程继承 —— 主 App 会起 node 跑本地服务，
// 那个 node 也会加载这个 dylib。它没有 NSApplication，真跑起来会 abort 并把
// 「本地服务启动超时」的弹窗怼到用户脸上（实测）。所以先认亲：不是本 App 就什么都不做。
static BOOL miIsHostApp(void) {
    NSBundle *b = [NSBundle mainBundle];
    if (![b.bundleIdentifier isEqualToString:@"com.papllion95.musicid"]) return NO;
    NSString *exe = b.executablePath.lastPathComponent;
    return [exe isEqualToString:@"AuditID"];
}



// ---------------------------------------------------------------- 通知横幅（ListeningHUD）

// 横幅是主 App 里的 Swift 类 main.ListeningHUD（NSWindow 子类，内容视图是
// NSVisualEffectView 毛玻璃），只有编译产物没有源码。它没有把 showPanel/hidePanel
// 标成 @objc，所以拿不到那两个 selector；但 initWithContentRect:... 是 @objc 的，
// 每个横幅实例都要走它 —— 从这里挂进去，横幅一建好就能往里面塞自己的视图。
static IMP gOrigHUDInit = NULL;

static void miHUDInstall(id win);

static id miHUDInit(id self, SEL _cmd, CGRect r, NSUInteger mask, NSUInteger backing, BOOL defer) {
    id out = ((id (*)(id, SEL, CGRect, NSUInteger, NSUInteger, BOOL))gOrigHUDInit)(self, _cmd, r, mask, backing, defer);
    miLog(@"hud init: self=%@ out=%@ rect=%@", self, out, NSStringFromRect(NSRectFromCGRect(r)));
    if (out) {
        // 布局是异步完成的，等一拍再插视图，否则拿到的是 0 尺寸的 frame。
        dispatch_async(dispatch_get_main_queue(), ^{ miHUDInstall(out); });
    }
    return out;
}

static void miHUDDump(id win) {
    if (!getenv("MUSICID_MENU_DEBUG")) return;
    NSView *cv = [win contentView];
    NSMutableString *s = [NSMutableString string];
    [s appendFormat:@"win.frame=%@ level=%ld content=%@\n", NSStringFromRect([win frame]), (long)[win level], cv];
    void (^walk)(NSView *, int) = nil;
    __block void (^w)(NSView *, int) = nil;
    w = ^(NSView *v, int d) {
        NSMutableString *pad = [NSMutableString string];
        for (int i = 0; i < d; i++) [pad appendString:@"  "];
        [s appendFormat:@"%@%@ frame=%@ hidden=%d", pad, [v class], NSStringFromRect([v frame]), (int)v.isHidden];
        if ([v isKindOfClass:[NSTextField class]]) {
            [s appendFormat:@" text=\"%@\" size=%.1f", ((NSTextField *)v).stringValue, ((NSTextField *)v).font.pointSize];
        }
        [s appendString:@"\n"];
        for (NSView *c in v.subviews) w(c, d + 1);
    };
    (void)walk;
    w(cv, 0);
    [[s dataUsingEncoding:NSUTF8StringEncoding] writeToFile:@"/tmp/hudtree.log" atomically:YES];
}

static __weak id gHUDWin = nil;

// ---------------------------------------------------------------- 横幅里的波形

// 横幅本身是主 App 画的：左边 40x22 的 App 图标、两行字（AuditID / 正在听取…）、
// 右边 20x26 的圆 X。中间从 x≈117 到 x≈262 是一大片空白 —— 正好放一条波形。
// 用 NSView 自己画：18 根 2pt 宽的圆角柱，蓝渐变，走「行波 + 呼吸」，
// 和菜单栏图标同一套感觉，用户一眼就知道它真的在听。
@interface MIWaveView : NSView
@property(nonatomic, strong) NSTimer *timer;
@property(nonatomic) CFTimeInterval t0;
@end

@implementation MIWaveView
- (BOOL)isFlipped { return NO; }
- (void)start {
    if (self.timer) return;
    self.t0 = CACurrentMediaTime();
    __weak typeof(self) weakSelf = self;
    self.timer = [NSTimer timerWithTimeInterval:1.0 / 30.0 repeats:YES block:^(NSTimer *tt) {
        MIWaveView *me = weakSelf;
        if (!me) { [tt invalidate]; return; }
        // 横幅收起来时立刻停手，别在后台白烧 30fps
        if (!me.window || !me.window.isVisible) return;
        [me setNeedsDisplay:YES];
    }];
    [[NSRunLoop mainRunLoop] addTimer:self.timer forMode:NSRunLoopCommonModes];
}
- (void)stop { [self.timer invalidate]; self.timer = nil; }
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (self.window) [self start]; else [self stop];
}
- (void)drawRect:(NSRect)dirty {
    CGFloat W = self.bounds.size.width, H = self.bounds.size.height;
    if (W < 20 || H < 8) return;
    const int n = 18;
    const CGFloat bw = 2.0;              // 柱宽 2pt
    CGFloat pitch = (W - bw) / (CGFloat)(n - 1);
    if (pitch > 6.0) pitch = 6.0;        // 太宽就收紧，别拉成栅栏
    CGFloat totalW = bw + pitch * (n - 1);
    CGFloat x0 = (W - totalW) / 2.0;
    CGFloat midY = H / 2.0;
    CGFloat maxH = MIN(H - 12.0, 30.0);
    CGFloat t = CACurrentMediaTime() - self.t0;

    NSGradient *g = [[NSGradient alloc] initWithStartingColor:[NSColor colorWithSRGBRed:0.16 green:0.34 blue:0.95 alpha:0.95]
                                             endingColor:[NSColor colorWithSRGBRed:0.40 green:0.68 blue:1.0 alpha:0.95]];
    for (int i = 0; i < n; i++) {
        // 行波从中往两端推：用 |i - (n-1)/2| 做相位，视觉上像声音从中间散开。
        CGFloat d = fabs((CGFloat)i - (CGFloat)(n - 1) / 2.0);
        CGFloat travel = sin(t * 3.1 - d * 1.15);
        CGFloat breath = 0.80 + 0.20 * sin(t * 1.05);
        CGFloat k = 0.30 + 0.70 * (0.5 + 0.5 * travel) * breath;
        k = MAX(0.12, MIN(1.0, k));
        CGFloat h = maxH * k;
        if (h < bw) h = bw;
        NSRect r = NSMakeRect(x0 + i * pitch, midY - h / 2.0, bw, h);
        NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:r xRadius:bw / 2.0 yRadius:bw / 2.0];
        [g drawInBezierPath:path angle:90];
    }
}
@end

// 横幅左边那个 40x22 的 NSImageView 是主 App 用 NSImageNameApplicationIcon
// 拿到的图标 —— 也就是 dock 里那个。换了 Bundle 的 AppIcon.icns 之后它会跟着变，
// 但 icns 里没有 22pt 这一档时 AppKit 会拿最近的位图硬缩，边缘会糊。
// 这里直接从 bundle 里取 512 那一档自己缩，缩略质量比 AppKit 兜底好。
static void miHUDIcon(NSView *content) {
    NSImage *art = nil;
    NSURL *u = [[NSBundle mainBundle] URLForResource:@"AppIcon" withExtension:@"icns"];
    if (u) art = [[NSImage alloc] initWithContentsOfURL:u];
    if (!art) return;

    // 2.0：从 icns 里挑「不小于 512 的最小那一档」，自己降到 22pt。
    // 直接把整份 icns 交给 NSImageView 的话，AppKit 会挑最近的一档硬缩，
    // 22pt 下五根柱子的边缘会糊成一片（4x 放大实测可见 LANCZOS 缺失的锯齿）。
    // 这里按 22pt@2x = 44px 精确重采样一次，缩略质量由 CoreGraphics 负责。
    // 2.0.1：22 → 26。用户反馈横幅里的图标比两边文字小一号。
    // Swift 那侧的 NSImageView 是 {{12,18},{40,22}}，这里把框一起放大到 26 见方
    // 并垂直居中（横幅 58 高：(58-26)/2 = 16）。文字在 x=60，不会撞上。
    const CGFloat pt = 26.0;
    const NSInteger px = (NSInteger)llround(pt * 2.0);
    NSImageRep *best = nil;
    for (NSImageRep *rep in art.representations) {
        NSInteger w = rep.pixelsWide;
        if (w < px) continue;
        if (best == nil || w < best.pixelsWide) best = rep;
    }
    NSImage *small = nil;
    if (best) {
        NSImage *srcImg = [[NSImage alloc] initWithSize:NSMakeSize(best.pixelsWide, best.pixelsHigh)];
        [srcImg addRepresentation:best];
        NSBitmapImageRep *scaled = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL pixelsWide:px pixelsHigh:px
            bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
            colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        scaled.size = NSMakeSize(pt, pt);
        NSGraphicsContext *gc = scaled ? [NSGraphicsContext graphicsContextWithBitmapImageRep:scaled] : nil;
        if (gc) {
            [NSGraphicsContext saveGraphicsState];
            [NSGraphicsContext setCurrentContext:gc];
            gc.imageInterpolation = NSImageInterpolationHigh;
            [srcImg drawInRect:NSMakeRect(0, 0, pt, pt)
                      fromRect:NSZeroRect
                     operation:NSCompositingOperationSourceOver
                      fraction:1.0
                respectFlipped:NO
                         hints:@{NSImageHintInterpolation: @(NSImageInterpolationHigh)}];
            [NSGraphicsContext restoreGraphicsState];
            small = [[NSImage alloc] initWithSize:NSMakeSize(pt, pt)];
            [small addRepresentation:scaled];
        }
    }

    for (NSView *v in content.subviews) {
        if (![v isKindOfClass:[NSImageView class]]) continue;
        NSImageView *iv = (NSImageView *)v;
        if (NSWidth(iv.frame) < 24 || NSHeight(iv.frame) > 30) continue;   // 只认左边那个小图标位
        iv.image = small ? small : art;
        iv.imageScaling = NSImageScaleProportionallyUpOrDown;
        iv.frame = NSMakeRect(11, 16, pt, pt);
        iv.wantsLayer = YES;
        // 22pt 的图标在深色横幅上要多一点存在感，一层极淡的投影就够
        iv.layer.shadowColor = [NSColor blackColor].CGColor;
        iv.layer.shadowOpacity = 0.28f;
        iv.layer.shadowRadius = 3.0f;
        iv.layer.shadowOffset = CGSizeMake(0, -1);
        miLog(@"hud icon: %@", NSStringFromRect(iv.frame));
    }
}

static void miHUDInstall(id win) {
    if (!win) return;
    // 2.2.0：横幅已下线，不再往里塞波形视图。
    return;
    miHUDDump(win);
    NSView *content = [win contentView];
    if (!content) return;
    miHUDIcon(content);
    for (NSView *v in content.subviews) {
        if ([v isKindOfClass:[MIWaveView class]]) return;   // 已经装过了
    }

    // 找 X 按钮和两块文字的右边界，波形就摆在它们之间的空档里。
    NSButton *xBtn = nil;
    CGFloat labelRight = 0;
    for (NSView *v in content.subviews) {
        if ([v isKindOfClass:[NSButton class]]) xBtn = (NSButton *)v;
        else if ([v isKindOfClass:[NSTextField class]]) labelRight = MAX(labelRight, NSMaxX(v.frame));
    }
    if (labelRight <= 0) labelRight = 120;
    CGFloat left = labelRight + 14;
    CGFloat right = xBtn ? NSMinX(xBtn.frame) - 12 : NSWidth(content.bounds) - 12;
    if (right - left < 40) return;              // 空档太窄就不塞，别硬挤

    MIWaveView *wave = [[MIWaveView alloc] initWithFrame:NSMakeRect(left, 0, right - left, NSHeight(content.bounds))];
    wave.autoresizingMask = NSViewHeightSizable;
    // 毛玻璃上是浅色底，波形用蓝，不加背景
    [content addSubview:wave];
    [wave start];
    miLog(@"hud wave: frame=%@", NSStringFromRect(wave.frame));
}

// 每 0.25s 扫一遍 NSApp.windows，发现横幅就把自己挂上去（只挂一次）。
static void miHUDPoll(void) {
    static Class hudCls = Nil;
    if (!hudCls) hudCls = objc_getClass("_TtC4main12ListeningHUD");
    if (!hudCls) return;
    for (NSWindow *w in [NSApp windows]) {
        if (![w isKindOfClass:hudCls]) continue;
        if (w != gHUDWin) {
            gHUDWin = w;
            miHUDInstall(w);
        }
        // 2.2.0：虽然我们不再主动显示它，但主 App 自己的 Swift 侧仍可能在
        // 别的路径上把横幅摆出来（实测它会挂在 Y≈1022 屏幕外，某些分辨率下
        // 又会真的露出来一角）。既然产品上已经决定「不要横幅」，
        // 这里就得当最后一道闸：只要发现它可见就收掉。
        if ([w isVisible]) [w orderOut:nil];
        return;
    }
}

// ---------------------------------------------------------------- 手动调出横幅
// 主 App 的 Swift 侧有 ListeningHUD，但只有它自己那套时机。实测本机整段识别
// 里窗口一直停在 Y=1022（屏幕外）、onscreen=false —— 用户根本没看见。
// 这里自己把窗口摆到屏幕右上角再 orderFront，识别结束再自己收。
static void miHUDHide(void) {
    id win = gHUDWin;
    if (win && [win isKindOfClass:[NSWindow class]]) [(NSWindow *)win orderOut:nil];
    gHUDShownByUs = NO;
}

// 2.2.0：识别横幅整个下线。
// 理由：它和菜单栏图标、面板本身在说同一件事（正在听 / 出结果了），
// 却飘在屏幕右上角挡着别的窗口；成功时面板会自动摊开，横幅更没必要。
// 这里保留函数签名（调用点还有好几处），但不再显示任何窗口。
// 主 App 自己那套 ListeningHUD 时机也从没让窗口真正上过屏（实测停在 Y=1022），
// 所以不用管它 —— 它不显示，我们也不补显示。
static void miHUDShowFor(NSTimeInterval seconds) {
    (void)seconds;
}

__attribute__((constructor)) static void miBoot(void) {
    if (!miIsHostApp()) return;

    // 关键：LSEnvironment 的环境变量会被主 App 派生的子进程继承。主 App 用
    // runtime/bin/node 起本地服务，那个 node 会拿 @executable_path 去解析本 dylib
    // （解析到 node 自己旁边 → 文件不存在）→ dyld 直接让 node 退出 →
    // App 弹「本地服务启动超时」。在这里清掉，子进程就干净了。
    unsetenv("DYLD_INSERT_LIBRARIES");

    Method m = class_getInstanceMethod([NSStatusBar class], @selector(statusItemWithLength:));
    if (m) gOrigStatusItem = method_setImplementation(m, (IMP)miStatusItemWithLength);

    Method si = class_getInstanceMethod(NSClassFromString(@"NSStatusBarButton"), @selector(setImage:));
    if (si) gOrigSetImage = method_setImplementation(si, (IMP)miSetImage);

    Method show = class_getInstanceMethod([NSPopover class], @selector(showRelativeToRect:ofView:preferredEdge:));
    if (show) gOrigShow = method_setImplementation(show, (IMP)miShowRelativeToRect);

    // 通知横幅：main.ListeningHUD 是 Swift 类。**不能**给它的 objc 方法打补丁 ——
    // Swift 内部构造是静态派发到 ...cfc（Swift 实现），只有外部 objc 调用才走
    // ...cfcTo 那个 thunk，method_setImplementation 换掉的是 thunk，拦不到 setter。
    // 改成扫窗口：Swift 类的 objc 名是 "_TtC4main12ListeningHUD"。
    Class hud = objc_getClass("_TtC4main12ListeningHUD");
    miLog(@"hud class=%@", hud ? NSStringFromClass(hud) : @"not found");

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
        buildMenu();
        if (!gItem) {
            // 有些启动路径不经过 statusItemWithLength:，退一步从 NSApp 的窗口列表里找不到，
            // 那就等下一轮 attach 再试；连不上就安静退出，不影响主 App。
        }
        gStateAt = CACurrentMediaTime();
        gFrameTimer = [NSTimer timerWithTimeInterval:1.0 / 20.0 repeats:YES block:^(NSTimer *t) {
            // 布局可能比 statusItemWithLength: 晚好几帧才完成，连不上就每帧重试。
            if (!gAttached) attach();
            applyState();
        }];
        [[NSRunLoop mainRunLoop] addTimer:gFrameTimer forMode:NSRunLoopCommonModes];
        NSTimer *hudTimer = [NSTimer timerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *t) {
            miHUDPoll();
        }];
        [[NSRunLoop mainRunLoop] addTimer:hudTimer forMode:NSRunLoopCommonModes];
        // 轮询自适应：静止时 1.2 秒一次就够，识别期间提速到 0.4 秒。
        // 原因是 1.2 秒的采样周期比很多轮次还长 —— 一轮 4 秒的识别可能整段
        // 落在两次轮询之间的缝里，applyPoll 一次也看不到 listening=true，
        // 图标就一直是白的。租约期内用 0.4 秒，短过一个典型轮次就不会漏。
        gPollTimer = [NSTimer timerWithTimeInterval:0.4 repeats:YES block:^(NSTimer *t) {
            static int tick = 0;
            tick++;
            BOOL hot = (gListenLeaseUntil > CACurrentMediaTime()) || gState == MIStateListening
                       || gState == MIStateLoading;
            if (!hot && (tick % 3) != 0) return;   // 冷态下每 3 拍（1.2 秒）问一次
            pollAsync();
        }];
        [[NSRunLoop mainRunLoop] addTimer:gPollTimer forMode:NSRunLoopCommonModes];
        pollAsync();
    });
}
