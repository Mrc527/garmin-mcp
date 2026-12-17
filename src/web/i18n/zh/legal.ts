import type en from "../en/legal.js";

/** Translations (zh): legal. Every key of ../en/legal.ts, the same placeholders and markup. */
export default {
  "legal.updated": "最后更新：{date}",
  "legal.onThisPage": "本页内容",
  "legal.englishPrevails": "本页面还提供其他语言版本。如果译文与英文版本不一致，以英文版本为准。",
  "legal.seeTerms": "另请参阅<a href=\"/terms\">使用条款</a>。",
  "legal.seePrivacy": "另请参阅<a href=\"/privacy\">隐私政策</a>。",
  "legal.duration.minutes.one": "{n} 分钟",
  "legal.duration.minutes.other": "{n} 分钟",
  "legal.duration.hours.one": "{n} 小时",
  "legal.duration.hours.other": "{n} 小时",
  "legal.duration.days.one": "{n} 天",
  "legal.duration.days.other": "{n} 天",

  "legal.privacy.title": "隐私政策",
  "legal.privacy.intro": "本政策说明 {app} 会存储你的哪些信息、为什么存储、存储多久，以及还有谁会收到你的数据。简而言之：我们只保留服务所需的数据，你的 Garmin 密码永远不会到达此服务器，你的个人 API 密钥会加密存储，你的运动记录和健康数据不会被存储。",
  "legal.privacy.introAnalytics": "本政策说明 {app} 会存储你的哪些信息、为什么存储、存储多久，以及还有谁会收到你的数据。简而言之：除<a href=\"#analytics\">网站分析</a>外，我们只保留服务所需的数据，你的 Garmin 密码永远不会到达此服务器，你的个人 API 密钥会加密存储，你的运动记录和健康数据不会被存储。",

  "legal.privacy.controller.title": "谁对你的数据负责",
  "legal.privacy.controller.text": "{site} 上的 {app} 由瑞士卢加诺（Lugano）的 {operator} 运营。{operator} 对你的个人数据负责，是瑞士《联邦数据保护法》（FADP）以及（在适用时）欧盟《通用数据保护条例》（GDPR）所指的数据控制者。",
  "legal.privacy.controller.contact": "如对你的数据有任何疑问，或希望行使你的权利，请发送电子邮件至 {email}。",

  "legal.privacy.data.title": "我们存储哪些数据及原因",
  "legal.privacy.data.lead": "我们只存储服务运行所需的数据：",
  "legal.privacy.data.leadAnalytics": "除<a href=\"#analytics\">网站分析</a>外，我们只存储服务运行所需的数据：",
  "legal.privacy.data.account": "<strong>你的账户。</strong>你的电子邮件地址以及你为 {app} 设置的密码。密码仅以 scrypt 哈希值的形式存储，因此我们无法看到它。我们还会存储你创建账户和上次登录的时间，以及账户是否已停用、是否为管理员账户。我们需要这些信息来为你提供账户并保障其安全。",
  "legal.privacy.data.request": "<strong>你的访问申请。</strong>如果你申请访问，我们会存储你写给管理员的留言，以便管理员做出决定。你的申请获批后，该留言即被删除。如果本服务设置了邮件服务器，并且管理员没有关闭电子邮件通知，你的电子邮件地址和这条留言还会通过电子邮件发送给管理员（参见“谁会收到你的数据”）。你的申请获批后，如果本服务设置了邮件服务器，你会在你的电子邮件地址收到一封欢迎电子邮件，语言与你提交申请时使用的语言相同（我们会将该语言保存在你的账户中）。在 {app} 尚未开放期间，管理员还可以开启自动回复：这样你会收到一封说明此情况的电子邮件：提交申请后立即收到（如果你之前已提交申请，则稍后收到）。",
  "legal.privacy.data.throwaway": "<strong>一次性地址。</strong>{app} 不接受一次性电子邮件服务的地址。如果你使用此类地址注册，不会保存任何账户或申请。如果本服务设置了邮件服务器，我们会向该地址发送一封电子邮件说明此情况，并且只在内存中保留该地址，最多一天，以免再次发送该电子邮件。",
  "legal.privacy.data.invite": "<strong>邀请码。</strong>如果你使用邀请码注册，该邀请会记录你的电子邮件地址以及你使用它的时间。",
  "legal.privacy.data.garmin": "<strong>你的 Garmin 连接。</strong>你的 Garmin 用户名、你在账户页面粘贴的个人 API 密钥（你在 Garmin 自己的页面上创建的那个）、该密钥的哈希、服务器用它换来的访问令牌、该令牌的到期时间、密钥是否仍然有效，以及你的设置：单位、只读模式和时区，连同你连接的时间和当时测试请求的结果（你最近 30 天有多少条运动记录，或者请求为什么失败）。这些内容以 AES-256-GCM 加密存储。你在 Garmin 自己的页面（connect.garmin.com，设置，个人 API 令牌）创建密钥，所以你的 Garmin 密码永远不会到达此服务器。我们需要密钥来为你访问你的 Garmin 数据。",
  "legal.privacy.data.apps": "<strong>已连接的 AI 应用。</strong>当你连接一个 AI 应用时，我们会存储该应用的注册信息（它为自己提供的名称和网址），以及允许它代表你的账户执行操作的令牌。令牌仅以哈希值的形式存储。我们还会存储每个连接的建立时间和上次使用时间，以便你查看并撤销它。",
  "legal.privacy.data.activity": "<strong>活动日志。</strong>对于 AI 应用的每个操作（例如一次工具调用，如 <code>garmin_list_workouts</code>），我们记录时间、应用、工具、耗时和是否成功。我们不记录读取的内容：没有运动记录、每日活动、心率、睡眠，也没有你运动记录中的位置。你在已连接应用页面可以看到最近的条目，我们用日志来发现错误和滥用。管理员还能看到来自日志的统计，按账户和总计：多少次操作、哪些工具和应用、多少次失败。我们还会统计为你的账户发送到 Garmin 的请求，只记录每次请求的时间，用于按用户执行调用限制。这些计数在 8 天后删除。",
  "legal.privacy.data.sessions": "<strong>浏览器会话。</strong>当你登录时，你的浏览器会在 Cookie 中获得一个随机会话代码。我们只存储它的哈希值，以及它的创建时间和过期时间。",
  "legal.privacy.data.resets": "<strong>密码重置链接。</strong>当你要求重置密码时，我们会为电子邮件中的链接生成一个随机代码。我们只存储它的哈希值，有效期为一小时，并在其过期一天后删除。我们需要它来确保链接可用，且只能使用一次。",
  "legal.privacy.data.ip": "<strong>IP 地址。</strong>与所有网站一样，服务器可以看到每个请求的 IP 地址。{app} 仅将其保存在内存中，最多保存一天，用于限制重复尝试，例如过多的登录尝试。它不会将 IP 地址保存到数据库或日志中。",
  "legal.privacy.data.ipMcp": "<strong>IP 地址。</strong>与所有网站一样，服务器可以看到每个请求的 IP 地址。{app} 仅将其保存在内存中，最多保存一天，用于限制重复尝试，例如过多的登录尝试。它不会将 IP 地址保存到数据库或日志中。对于来自 AI 应用的请求，服务器还会将该地址发送给 Matomo（见<a href=\"#analytics\">网站分析</a>）。",
  "legal.privacy.data.log": "<strong>服务器日志。</strong>服务器会为登录失败、新建账户或出错等事件写入简短的技术日志。日志不包含密码、令牌、IP 地址，也不包含你的 Garmin 数据的内容。但当某项操作失败时，错误信息可能包含一些简短的详细信息，例如被 Garmin 拒绝的某个值。",

  "legal.privacy.content.title": "你的运动记录和健康数据不会被存储",
  "legal.privacy.content.text": "当 AI 应用请求你的运动记录、每日活动、步数、心率、睡眠、压力、身体电量、HRV、体重、VO2max 或健身年龄时，{app} 从 Garmin 获取并转发给应用。它们不会保存在数据库或磁盘上。这包括 FIT 文件和你运动记录中的位置。为了节省对 Garmin 的调用，最近的回答会在服务器内存中保留 2 到 30 分钟（每位用户最多 20 MB），服务器重启后即消失。服务器日志只保存上面描述的简短错误详情。你的账户页面显示连接时测试请求的结果，并且绝不会仅仅为了显示页面而向 Garmin 请求。",

  "legal.privacy.bases.title": "法律依据",
  "legal.privacy.bases.lead": "我们依照瑞士 FADP 处理你的数据。在适用 GDPR 的情况下，我们依据以下法律依据：",
  "legal.privacy.bases.contract": "<strong>合同</strong>（GDPR 第 6 条第 1 款 b 项）：提供你注册的服务，即你的账户、你的 Garmin 连接、你已连接的应用以及你的活动日志。",
  "legal.privacy.bases.health": "<strong>你的明确同意</strong>（GDPR 第 9 条第 2 款 a 项），适用于心率、睡眠和恢复等健康数据：当你连接 Garmin 账户并向 AI 应用询问这些数据时，即表示你给予了同意。你可以随时通过移除 Garmin 连接来撤回同意。",
  "legal.privacy.bases.interest": "<strong>正当利益</strong>（GDPR 第 6 条第 1 款 f 项）：保障服务的安全和正常运行，包括限制重复尝试、服务器日志、备份以及防范滥用。",
  "legal.privacy.bases.analytics": "<strong>正当利益</strong>（GDPR 第 6(1)(f) 条）：统计访问量并了解本网站页面的使用情况（见<a href=\"#analytics\">网站分析</a>）。",
  "legal.privacy.bases.analyticsMcp": "<strong>正当利益</strong>（GDPR 第 6(1)(f) 条）：统计访问量，并了解本网站页面以及通过 AI 应用使用本服务的情况（见<a href=\"#analytics\">网站分析</a>）。",
  "legal.privacy.bases.analyticsUserId": "<strong>正当利益</strong>（GDPR 第 6(1)(f) 条）：统计访问量，了解本网站页面的使用情况，并知道是哪个账户在登录状态下访问了这些页面（见<a href=\"#analytics\">网站分析</a>）。",
  "legal.privacy.bases.analyticsMcpUserId": "<strong>正当利益</strong>（GDPR 第 6(1)(f) 条）：统计访问量，了解本网站页面以及通过 AI 应用使用本服务的情况，并知道是哪个账户在使用（见<a href=\"#analytics\">网站分析</a>）。",
  "legal.privacy.bases.law": "<strong>法律义务</strong>（GDPR 第 6 条第 1 款 c 项）：当法律要求我们保留或提供数据时。",

  "legal.privacy.retention.title": "我们保留数据的时间",
  "legal.privacy.retention.account": "<strong>账户：</strong>直到你或管理员将其删除。",
  "legal.privacy.retention.garmin": "<strong>Garmin 连接：</strong>直到你在 Garmin 账户页面将其移除，或你删除你的账户。之后你的密钥和令牌会从本服务器删除。密钥本身在 Garmin 侧保持有效，直到你在那里删除它（connect.garmin.com，设置，个人 API 令牌）。",
  "legal.privacy.retention.request": "<strong>访问申请：</strong>如被拒绝则立即删除；如无人处理，则在 30 天后删除。写给管理员的留言会在申请获批时删除。有关某个申请的通知电子邮件会保留在管理员的邮箱中，直到管理员将其删除。在“{app} 尚未开放”的自动回复开启期间，未处理的申请不会在 30 天后删除，而是保留到得到处理为止。",
  "legal.privacy.retention.sessions": "<strong>浏览器会话：</strong>直到你退出登录，最长 {lifetime}。",
  "legal.privacy.retention.resets": "<strong>密码重置链接：</strong>一小时，所存储的代码将在链接过期一天后删除。",
  "legal.privacy.retention.tokens": "<strong>应用连接：</strong>访问令牌的有效期为 {access}。连接会在你撤销它时结束，或在连续 {refresh}未使用后结束。每个令牌会在过期一天后被删除。",
  "legal.privacy.retention.clients": "<strong>应用注册信息</strong>（不与你的账户关联）：如果没有人批准该应用，则在一天后删除；否则，在不再有任何连接使用它时删除，但最早在其首次获批 90 天后删除。",
  "legal.privacy.retention.activity": "<strong>活动日志：</strong>90 天。<strong>Garmin 请求计数：</strong>8 天。",
  "legal.privacy.retention.invites": "<strong>邀请：</strong>直到管理员删除该邀请。删除账户不会将你的电子邮件地址从你使用过的邀请中移除，因此请联系我们，我们会将其删除。",
  "legal.privacy.retention.log": "<strong>服务器日志：</strong>保存在大小有限的文件中（总计 50 MB）。最旧的记录会被覆盖。",
  "legal.privacy.retention.backups": "<strong>备份：</strong>每次软件更新或回滚之前，或者手动操作时，系统会创建一份数据库副本，并且只保留最新的 10 份副本。这些副本保存在同一台服务器上。你删除的数据可能会保留在这些副本中，直到它们被替换。你的 Garmin 连接在副本中仍保持加密。",

  "legal.privacy.recipients.title": "谁会收到你的数据",
  "legal.privacy.recipients.lead": "我们不会出售你的数据，不会与广告商共享，也不会用它来训练 AI 模型。你的数据只会提供给：",
  "legal.privacy.recipients.garmin": "<strong>Garmin。</strong>为了访问你的数据，{app} 把你或你的 AI 应用发出的请求连同从你的个人 API 密钥换来的访问令牌一起发送给 Garmin：读取运动记录、FIT 文件、每日活动、步数、心率、睡眠、压力、身体电量、HRV、体重、VO2max 和健身年龄。Garmin Oy 是你 Garmin 账户中数据的独立控制者，按其自己的隐私政策处理。",
  "legal.privacy.recipients.apps": "<strong>你连接的 AI 应用。</strong>每个你批准的应用，例如 Anthropic 的 Claude 或 OpenAI 的 ChatGPT，会收到它请求的运动和健康数据。应用如何使用这些数据，由它自己的条款和隐私政策以及你在那个应用里的设置决定。我们无法控制。",
  "legal.privacy.recipients.hosting": "<strong>我们的托管服务提供商。</strong>{app} 运行在向云托管服务提供商租用的服务器上。该提供商为我们存储数据，不得将其用于自身目的。",
  "legal.privacy.recipients.admin": "<strong>管理员。</strong>{app} 的管理员可以看到账户列表，其中包括电子邮件地址、状态、是否已连接 Garmin、上次登录时间、过去 7 天的工具调用次数，以及访问申请中的留言。管理页面永远不会显示你的 Garmin 令牌或你的 Garmin 数据。如果本服务设置了邮件服务器，并且管理员没有关闭有关访问申请的电子邮件通知（通知默认是打开的），管理员还会通过电子邮件收到每个新申请的电子邮件地址和留言。这些电子邮件通过本服务的邮件服务器发送。",
  "legal.privacy.recipients.matomo": "<strong>Matomo</strong>（位于 <code>{host}</code>，由运营者运行）：<a href=\"#analytics\">网站分析</a>中所述的访问数据。",
  "legal.privacy.recipients.authorities": "<strong>主管机关</strong>，仅在法律要求时。",
  "legal.privacy.recipients.noTracking": "我们不使用任何分析、广告或跟踪服务，这些页面也不会从其他网站载入任何内容。",
  "legal.privacy.recipients.analytics": "我们不使用任何广告服务。为统计访问量，我们使用网站分析工具 Matomo（见<a href=\"#analytics\">网站分析</a>）。除 Matomo 外，这些页面不会从其他网站载入任何内容。",

  "legal.privacy.transfers.title": "在其他国家或地区处理的数据",
  "legal.privacy.transfers.text": "{app} 存储的数据保存在其服务器和备份中，位于托管服务提供商处。Garmin 和你连接的 AI 应用可能会在其他国家或地区处理你的数据，包括美国。这是因为你选择了使用它们的服务。如果你申请访问，你的电子邮件地址和留言可能会通过电子邮件发送给管理员，申请获批后你还可能收到一封欢迎电子邮件。在 {app} 尚未开放期间，你还可能收到一封说明此情况的电子邮件。如果你忘记了密码，或者管理员为你发送了重置链接，你可能会收到一封重置密码的电子邮件。在这些情况下，邮件服务器的提供商也可能会处理这些电子邮件。它们的隐私政策说明了它们在何处处理数据以及如何保护数据。",

  "legal.privacy.security.title": "我们如何保护你的数据",
  "legal.privacy.security.encryption": "你的 Garmin 连接，连同密钥和令牌，以 AES-256-GCM 加密。{app} 的密码用 scrypt 哈希，会话代码、重置代码、令牌和邀请代码只以哈希形式存储。",
  "legal.privacy.security.transport": "与 {app} 的连接使用 HTTPS，与 Garmin 的连接也使用 HTTPS。",
  "legal.privacy.security.web": "表单受到保护，可防范伪造请求；页面在严格的内容安全策略下运行；重复尝试会受到限制。",
  "legal.privacy.security.server": "本服务在一个受严格限制、没有额外权限的容器中运行，除数据文件夹外，其文件系统均为只读。",
  "legal.privacy.security.token": "因为 {app} 代表你和 Garmin 通信，服务器持有加密密钥，可以解密你的个人 API 密钥。所以它从不询问你的 Garmin 密码，只询问你在 Garmin 自己的页面上创建的密钥，你可以随时在 <a href=\"/account\">Garmin 账户</a>页面移除它（并在 Garmin 撤销）。",
  "legal.privacy.security.report": "没有任何系统是绝对安全的。如果你发现安全问题，请报告至 {email}。我们会尽快回复，并修复已确认的问题。",

  "legal.privacy.rights.title": "你的权利",
  "legal.privacy.rights.lead": "你有权了解我们持有你的哪些数据、获取副本、要求更正或删除数据、限制或反对对数据的使用，以及将数据转移到其他地方。其中很多操作你可以自己完成：",
  "legal.privacy.rights.garmin": "在 <a href=\"/account\">Garmin 账户</a>页面更改或移除你的 Garmin 连接。对于你的 Garmin 账户本身中的数据，请使用 Garmin App 或联系 Garmin。",
  "legal.privacy.rights.apps": "在<a href=\"/account/connections\">已连接的应用</a>页面查看你已连接的应用和活动日志，并撤销任何应用的访问权限。",
  "legal.privacy.rights.delete": "在<a href=\"/account/security\">安全性</a>页面删除你的账户。这会立即删除你的账户、Garmin 连接、会话、应用连接和活动日志。备份中的副本会随着备份被替换而消失。你在 Garmin 的数据不会受到影响。",
  "legal.privacy.rights.email": "如有其他任何需求，请发送电子邮件至 {email}。我们会在 30 天内答复。",
  "legal.privacy.rights.complaint": "你也可以向数据保护机构投诉：在瑞士为联邦数据保护和信息专员（FDPIC），在欧盟为你居住或工作所在国家的数据保护机构。",

  "legal.privacy.cookies.title": "Cookie",
  "legal.privacy.cookies.lead": "{app} 只使用运行所必需的 Cookie，没有任何跟踪或广告 Cookie。这些 Cookie 只会发送到本网站，页面上的脚本无法读取它们，也不会与任何人共享。",
  "legal.privacy.cookies.leadAnalytics": "{app} 本身只使用下列运行所必需的 Cookie。这些 Cookie 只会发送到本网站，页面上的脚本无法读取它们，也不会与任何人共享。没有任何广告 Cookie。关于网站分析使用的 Cookie，见<a href=\"#analytics\">网站分析</a>。",
  "legal.privacy.cookies.session": "{name} 让你保持登录状态。它会在你退出登录时被删除，最长保留 {lifetime}。",
  "legal.privacy.cookies.pre": "{name} 保护登录和注册表单，防范伪造请求。它的有效期为 {lifetime}。",
  "legal.privacy.cookies.lang": "{name} 会记住你在语言菜单中选择的语言。它的有效期为 {lifetime}。",

  "legal.privacy.analytics.title": "网站分析",
  "legal.privacy.analytics.text": "我们使用由运营者托管在 <code>{host}</code> 的 Matomo，以了解本网站页面的使用情况。在你批准 AI 应用时，以及在回应表单提交的页面上，不会使用它。对于被统计的页面，Matomo 会收到：页面地址（不含问号或 # 之后的任何内容）、页面标题、你来自的其他网站页面的地址（同样不含上述部分；若来自本网站则不发送）、对下载和指向其他网站链接的点击、时间、页面载入速度、你的浏览器、操作系统、设备类型、屏幕尺寸和语言，以及你的 IP 地址。Matomo 是完整保存、缩短后保存还是不保存 IP 地址，以及这些数据保留多久，取决于运营者对 Matomo 的设置。",
  "legal.privacy.analytics.textMcp": "我们使用由运营者托管在 <code>{host}</code> 的 Matomo，以了解本网站页面的使用情况。你批准 AI 应用的页面，以及回应表单提交的页面，不会被统计。对于被统计的页面，Matomo 会收到：页面地址（不含问号或 # 之后的任何内容）、页面标题、你来自的其他网站页面的地址（同样不含上述部分；若来自本网站则不发送）、对下载和指向其他网站链接的点击、时间、页面载入速度、你的浏览器、操作系统、设备类型、屏幕尺寸和语言，以及你的 IP 地址。Matomo 是完整保存、缩短后保存还是不保存 IP 地址，以及这些数据保留多久，取决于运营者对 Matomo 的设置。",
  "legal.privacy.analytics.cookies": "Matomo 会为本网站设置自己的 Cookie，页面上的脚本可以读取它们。默认包括 <code>_pk_id</code>（随机的访客编号，13 个月）、<code>_pk_ses</code>（本次访问，30 分钟），如果你来自其他网站，还有 <code>_pk_ref</code>（来自哪个网站，6 个月）；每个名称末尾带有代表本网站的代码。Matomo 也可以设置为不使用任何 Cookie。",
  "legal.privacy.analytics.mcp": "<strong>通过 AI 应用的使用。</strong>Matomo 还会统计通过 AI 应用使用 {app} 的情况。这些事件由本服务器自行发送，且不会为此设置任何 Cookie。对于 AI 应用的每一次操作（一次工具调用），Matomo 会收到工具名称、是否成功、耗时和时间。当 AI 应用开始使用本服务时，Matomo 会收到该应用自称的名称和时间。每个事件都带有本服务的同一个固定地址，以及一个代表你账户、看似随机的编号。服务器使用密钥计算该编号：它不包含你的电子邮件地址或账户标识，但借助该密钥可以将其与你的账户对应起来。Matomo 不会收到应用请求的内容或得到的回答，也不会收到错误消息。演示账户不计入统计。在此删除账户不会从 Matomo 中删除这些事件；Matomo 保留它们多久取决于运营者的设置。",
  "legal.privacy.analytics.userId": "<strong>你的电子邮件地址。</strong>对于你在登录状态下打开的每个页面，以及 Matomo 统计的这类页面上的每次点击，Matomo 还会收到你的 {app} 账户的电子邮件地址。这会在 Matomo 中把这些访问与你的账户关联起来，Matomo 还可能把你登录前刚访问的页面也算入其中：任何能查看 Matomo 统计数据的人都能看到你的账户在何时访问了哪些页面。这属于个人数据。你退出登录后打开的页面以及演示账户的页面不带电子邮件地址。在此删除账户不会从 Matomo 中删除这些访问记录；Matomo 保留它们多久取决于运营者的设置。",
  "legal.privacy.analytics.mcpUserId": "<strong>通过 AI 应用的使用。</strong>Matomo 还会统计通过 AI 应用使用 {app} 的情况。这些事件由本服务器自行发送，且不会为此设置任何 Cookie。对于 AI 应用的每一次操作（一次工具调用），Matomo 会收到工具名称、是否成功、耗时和时间。当 AI 应用开始使用本服务时，Matomo 会收到该应用自称的名称和时间。每个事件都带有本服务的同一个固定地址、你的 {app} 账户的电子邮件地址，以及服务器使用密钥根据你的账户计算出的一个编号。电子邮件地址会在 Matomo 中把这些事件与你的账户关联起来：任何能查看 Matomo 统计数据的人都能看到你的账户在何时通过哪些应用使用了哪些工具。这属于个人数据。Matomo 不会收到应用请求的内容或得到的回答，也不会收到错误消息。演示账户不计入统计。在此删除账户不会从 Matomo 中删除这些事件；Matomo 保留它们多久取决于运营者的设置。",
  "legal.privacy.analytics.mcpNoIp": "对于这些事件，Matomo 不会收到你或该应用的 IP 地址：它看到的是本服务器的 IP 地址。",
  "legal.privacy.analytics.mcpIp": "Matomo 还会随每个事件收到 AI 应用请求所来自的 IP 地址。对于从其提供商服务器连接的托管 AI 应用，这是提供商的地址；对于从你自己的设备连接的应用，这就是你的 IP 地址。Matomo 可以据此推测位置。Matomo 是完整保存、缩短后保存还是不保存 IP 地址，取决于运营者对 Matomo 的设置。",

  "legal.privacy.children.title": "儿童",
  "legal.privacy.children.text": "{app} 不面向儿童。你必须年满 16 周岁才能使用。如果你认为有儿童创建了账户，请联系我们，我们会将其删除。",

  "legal.privacy.changes.title": "本政策的变更",
  "legal.privacy.changes.text": "当服务或法律发生变化时，我们会更新本政策。页面顶部的日期显示最近一次更改的时间。如果某项更改影响你的数据的使用方式，我们会在本网站上指出。",

  "legal.terms.title": "使用条款",
  "legal.terms.intro": "本条款适用于 {site} 上的 {app}。请在创建账户之前阅读本条款。使用本服务即表示你同意本条款。",

  "legal.terms.service.title": "本服务",
  "legal.terms.service.text": "{app} 通过 Garmin 官方的 Personal API 将 AI 应用连接到你的 Garmin 账户。它是由 {operator}（瑞士卢加诺）运营的免费独立开源项目。没有付费计划，也没有广告。",

  "legal.terms.affiliation.title": "与 Garmin 或 AI 提供商无关联",
  "legal.terms.affiliation.text": "{app} 是独立开源项目。它使用 Garmin 官方的 Personal API，但并非由 Garmin、Anthropic、OpenAI、Google 或任何其他 AI 提供商制作、关联或认可。Garmin 是 Garmin Oy 的注册商标。{app} 不使用任何 Garmin 的美术素材或标志。其他产品名称归其所有人所有。",

  "legal.terms.account.title": "你的账户",
  "legal.terms.account.age": "你必须年满 16 周岁。",
  "legal.terms.account.secret": "请使用属于你自己的电子邮件地址，并对你的 {app} 密码保密。请勿与他人共用你的账户。你需要对使用你的账户进行的一切操作负责。",
  "legal.terms.account.approval": "新账户可能需要管理员批准或邀请码。任何人都无权要求获得账户。",

  "legal.terms.garmin.title": "你的 Garmin 账户",
  "legal.terms.garmin.text": "你用个人 API 密钥连接你自己的 Garmin 账户，密钥在 Garmin 自己的页面（connect.garmin.com，设置，个人 API 令牌）创建。只连接属于你自己的 Garmin 账户。<a href=\"{url}\">Garmin</a> 的条款仍然适用于你。{app} 依赖 Garmin Personal API：当 Garmin 更改或限制它，或结束此服务的访问时，{app} 可能停止工作或工作方式不同。",

  "legal.terms.health.title": "不构成医疗建议",
  "legal.terms.health.text": "心率、睡眠、恢复、训练和其他数值来自你的手表和 Garmin App。{app} 和你的 AI 应用只是传递和解释这些数值，而 AI 应用可能会出错。它们不构成医疗建议，也不能代替医生。请勿仅凭这些数值做出有关健康的决定。",

  "legal.terms.safety.title": "不适用于导航或安全决策",
  "legal.terms.safety.text": "你运动记录中的位置（GPS 轨迹）来自你的手表，可能不精确、过时或不安全。不要依赖 {app} 或你的 AI 应用做导航或安全决策。跟随任何轨迹之前，先在地图上检查它，并以地面实际情况为准。",

  "legal.terms.ai.title": "你的 AI 应用执行的操作",
  "legal.terms.ai.access": "你连接的 AI 应用代表你行事。它们可以读取你的运动记录、每日活动、心率、睡眠、压力、身体电量、HRV、体重、VO2max 和健身年龄。Garmin Personal API 只允许读取：任何 AI 应用都不能更改或删除你 Garmin 账户中的任何内容。AI 应用会犯错，例如在距离、日期、单位或数值上。",
  "legal.terms.ai.responsible": "你决定连接哪些应用、向它们请求什么，并对结果负责：AI 应用用自己的话解释你的数据，可能会解释错。你可以随时在 <a href=\"/account/connections\">已连接应用</a>页面撤销某个应用的访问。",

  "legal.terms.use.title": "使用规范",
  "legal.terms.use.lead": "使用 {app} 时，请勿：",
  "legal.terms.use.law": "违反法律、Garmin 的条款或侵犯他人权利",
  "legal.terms.use.others": "访问你无权使用的账户或数据",
  "legal.terms.use.harm": "使服务或 Garmin Personal API 过载或攻击它们，或绕过它们的限制或安全",
  "legal.terms.use.report": "如果你发现安全问题，请报告至 {email}，而不要利用它。",

  "legal.terms.availability.title": "免费提供，不作任何保证",
  "legal.terms.availability.text": "本服务免费，并按“现状”提供。我们会尽力保持其运行和安全，但无法保证它始终可用、没有错误或适合你的用途。我们可能随时更改、限制或停止本服务或其部分功能。如果我们停止本服务，会尽量提前在本网站上公告。",

  "legal.terms.admin.title": "管理员可以做什么",
  "legal.terms.admin.text": "管理员可以批准或拒绝访问申请，停用、启用和删除账户，重置密码，结束应用连接，以及更改服务器设置，例如为所有人打开只读模式。例如，当本条款被违反、某个账户似乎落入他人之手，或者为了保护本服务及其用户时，管理员会采取这些措施。",

  "legal.terms.end.title": "终止使用",
  "legal.terms.end.text": "你可以随时停止使用：在<a href=\"/account/security\">安全性</a>页面删除你的账户，你的数据将按照<a href=\"/privacy\">隐私政策</a>中所述的方式删除。如果你违反本条款，或者本服务终止，我们可能会暂停或删除你的账户。",

  "legal.terms.liability.title": "责任",
  "legal.terms.liability.text": "在法律允许的范围内，{operator} 对使用 {app} 或无法使用它所造成的任何损害不承担责任。这包括错误或缺失的数值、错误或不安全的位置、关于你的健康、训练或安全的决策，以及丢失的数据。这不限制对故意或重大过失的责任，或法律不允许排除的任何其他责任。",

  "legal.terms.privacy.title": "隐私",
  "legal.terms.privacy.text": "<a href=\"/privacy\">隐私政策</a>说明了 {app} 存储哪些数据、为什么存储以及存储多久。",

  "legal.terms.changes.title": "本条款的变更",
  "legal.terms.changes.text": "我们可能会更改本条款，例如在服务发生变化时。页面顶部的日期显示最近一次更改的时间。如果你在更改后继续使用 {app}，则适用新的条款。如果你不同意新条款，可以删除你的账户。",

  "legal.terms.law.title": "适用法律",
  "legal.terms.law.text": "本条款受瑞士法律管辖。除非强制性法律另有规定，瑞士法院拥有管辖权。如果你是消费者，你仍受你居住国强制性法律的保护。",

  "legal.terms.contact.title": "联系方式",
  "legal.terms.contact.text": "对本条款有疑问？请发送电子邮件至 {email}，联系 {operator}。",
} satisfies Record<keyof typeof en, string>;
