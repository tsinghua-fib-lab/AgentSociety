import socket
import time

from agentsociety2.logger import get_logger

__all__ = ["find_free_ports", "wait_for_port"]

logger = get_logger()


def find_free_ports(num_ports: int = 1) -> list[int]:
    """临时绑定本机回环地址，向系统申请空闲 TCP 端口。

    :param num_ports: 要查找的端口数。
    :returns: 端口号列表，函数返回时已释放占用。
    """
    ports: list[int] = []
    sockets = []

    for _ in range(num_ports):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(("127.0.0.1", 0))
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        ports.append(s.getsockname()[1])
        sockets.append(s)
    for s in sockets:
        s.close()
    return ports


def wait_for_port(
    host: str, port: int, timeout: float = 30.0, check_interval: float = 0.5
) -> bool:
    """轮询 TCP 连接，等待服务开始监听。

    :param host: 目标主机名或 IPv4 地址。
    :param port: 目标端口。
    :param timeout: 允许轮询的时长（秒）。
    :param check_interval: 两次连接尝试的间隔（秒）。
    :returns: 连接成功时为真，轮询超时后为假。
    """
    start_time = time.time()
    while time.time() - start_time < timeout:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                sock.settimeout(1.0)
                result = sock.connect_ex((host, port))
                if result == 0:
                    # Port is open and listening
                    return True
        except (TimeoutError, OSError) as e:
            # 输出报错内容
            logger.warning(f"Error: {e}")
        time.sleep(check_interval)
    return False
