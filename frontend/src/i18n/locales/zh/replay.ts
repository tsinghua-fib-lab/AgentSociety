export default {
    day: "第{{day}}天",
    chatbox: {
        tabs: {
            reflection: "反思",
            agent: "智能体",
            user: "用户",
            survey: "问卷",
            metrics: "指标"
        },
        survey: {
            deleted: "问卷 {{id}}（已删除）",
            send: "发送问卷",
            preview: "预览",
            surveyName: "问卷名称",
            surveySent: "问卷已发送，等待智能体回复。",
            messageSent: "消息已发送，请等待智能体将消息保存到数据库并响应",
            sendFailed: "问卷发送失败，请重试。"
        },
        dialog: {
            sendFailed: "发送失败，已保留草稿。",
            sendSuccess: "消息已发送，等待智能体回复。"
        },
        metrics: {
            latest: "最新值",
            minimum: "最小值",
            maximum: "最大值",
            data: "查看数据",
            noMetrics: "没有可用的指标数据",
            step: "步数",
            value: "值"
        }
    },
    infoPanel: {
        title: "智能体信息",
        chooseAgent: "请在地图中选择一个智能体",
        unknown: "[未知]",
        currentStatus: "当前状态",
        statusHistory: "状态历史",
        name: "名称",
        id: "ID",
        showAsHeatmap: "点击显示为热力图",
        gender: "性别",
        age: "年龄",
        education: "教育水平",
        occupation: "职业",
        marriage_status: "婚姻状况",
        persona: "人格角色",
        background_story: "背景故事",
        status: "状态"
    },
    timelinePlayer: {
        reload: "刷新回放",
        previous: "上一步",
        play: "播放",
        pause: "暂停",
        next: "下一步",
        position: "回放进度",
        speed: "播放速度",
        mode: "播放模式",
        replay: "回放",
        live: "直播",
        stepSpeed: {
            "10s": "10秒/步",
            "5s": "5秒/步",
            "2s": "2秒/步",
            "1s": "1秒/步",
            "0.5s": "0.5秒/步",
            "0.25s": "0.25秒/步",
            "0.1s": "0.1秒/步"
        }
    }
}; 