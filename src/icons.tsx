import {
  GlobalOutlined,
  UserOutlined,
  ConsoleSqlOutlined,
  ApiOutlined,
  FileTextOutlined,
  CodeOutlined,
  ExperimentOutlined,
  ToolOutlined,
  ProfileOutlined,
  ThunderboltOutlined,
  DashboardOutlined,
  BookOutlined,
  BugOutlined,
  FileAddOutlined,
  BarChartOutlined,
  SafetyOutlined,
  FileSearchOutlined,
  LayoutOutlined,
  DeleteOutlined,
  SettingOutlined
} from '@ant-design/icons';

const MAP: Record<string, any> = {
  GlobalOutlined,
  UserOutlined,
  ConsoleSqlOutlined,
  ApiOutlined,
  FileTextOutlined,
  CodeOutlined,
  ExperimentOutlined,
  ToolOutlined,
  ProfileOutlined,
  ThunderboltOutlined,
  DashboardOutlined,
  BookOutlined,
  BugOutlined,
  FileAddOutlined,
  BarChartOutlined,
  SafetyOutlined,
  FileSearchOutlined,
  LayoutOutlined,
  // 回收站入口（侧栏用）
  DeleteOutlined,
  // 测试配置（v0.74.0，自动化组）
  SettingOutlined
};

export default function Icon({ name, style }: { name: string; style?: any }) {
  const Cmp = MAP[name] || ToolOutlined;
  return <Cmp style={style} />;
}