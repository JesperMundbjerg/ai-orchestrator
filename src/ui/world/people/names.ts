// Which of the two bodies goes with a name: each name the office gives (src/server/names.ts) and each regular's
// (regulars.ts). One that many share, like Alex or Yuki, goes where it is more common. A name that is on neither list
// has no body of its own: look.ts picks one by the agent's id. test/people-office.test.ts holds the lists to the office's.
const WOMEN = new Set(`
Ada Maja Freja Ida Clara Alma Sofie Nora Liv Esther Agnes Vera Ellen Selma Alice Alina Alisa Amelia Amy Anita Anna Annie Astrid Audrey Barbara Bea
Bella Berta Betty Bianca Blanca Brenda Camila Carla Carmen Carol Celia Chloe Cleo Cora Daisy Dalia Dana Della Diana Dina Dora Doris Eden Edith Edna
Eileen Elena Elisa Ella Elsa Elvira Emma Enid Erin Esme Eva Eve Faye Fiona Flora Gemma Gina Gloria Grace Greta Hanna Hazel Heidi Helen Hilda Holly
Ileana Ilse Ines Inga Ingrid Irene Iris Isabel Ivy Jade Jane Janet Jenny Jill Joan Joy Julia Julie June Kara Kate Katia Kay Keira Kira Laura Leah Lena
Leona Lidia Lila Lily Lina Linda Lisa Lola Loren Lorna Louisa Lucia Lucy Luna Lydia Mae Maia Maria Marie Marta Mary Megan Melina Mia Mila Mira Miriam
Molly Monica Nadia Nancy Nell Nina Norma Olga Oona Orla Paola Pat Paula Petra Pia Pilar Quinn Rita Rosa Rose Ruby Ruth Sally Sandra Sara Sierra Sofia
Sonia Stella Susan Sylvia Tara Tessa Tina Ulla Una Valeria Viola Wendy Willa Yara Zara Zoe Zora Anja Bodil Ebba Elin Else Karin Kirsten Lisbeth Lotte
Marit Mette Pernille Signe Siri Stine Tove Trine Ylva Aino Anu Eeva Kaisa Minna Sanna Tuuli Ailsa Carys Dara Eira Iona Mairi Sian Tegan Alba Aurelia
Belen Elsie Estelle Livia Maelle Mireille Nuria Romy Sabina Zelia Anya Daria Katya Milena Sasha Sonja Zofia Aida Aisha Amal Amani Amira Asma Aziza
Basma Dalal Dima Farah Fatima Hala Hana Hiba Iman Jana Laila Layan Leila Maha Marwa Mona Najla Nawal Nour Rania Rasha Reem Rima Sahar Salma Sana Wafa
Zaina Darya Laleh Pari Roya Shirin Tala Hila Noa Tamar Yael Aylin Ayse Canan Derya Ece Esra Ipek Leyla Nazli Pelin Seda Sema Sevgi Zeynep Asel Bayan
Dilara Elmira Aarti Aditi Amita Anjali Asha Avani Bhavna Chitra Deepa Devi Divya Gauri Geeta Hema Indira Isha Jaya Kajal Kavya Lata Leela Mala Manju
Meena Meera Naina Neha Nila Nisha Pooja Priya Radha Rani Rekha Rhea Rupa Sanya Sarita Seema Shreya Sonal Sudha Tanya Uma Veena Zoya Anika Fariha Kubra
Mahira Nazia Saira Shazia Champa Ai Akiko Aoi Asuka Aya Ayaka Chika Emi Eri Haruka Hitomi Kaori Keiko Kiko Kimi Mai Maki Mariko Mei Mika Miki Mio
Misaki Nao Rei Rina Saki Sakura Yoko Yui Yuki Yuna Yuri Fang Fei Hong Hui Jia Jing Lan Li Lian Lin Ling Na Ning Ping Qian Qing Shan Xia Xin Yan Ying
Yue Yun Zhen Ara Bomi Eun Hae Jisoo Mina Nari Seul Soo Sujin Yejin Anh Chi Dao Giang Ha Hanh Hien Hoa Lien Linh Loan Nga Ngoc Nhi Quyen Thao Thi Thu
Trang Trinh Van Anong Araya Kanya Mali Pim Suda Suri Ayu Citra Dewi Dian Eka Intan Putri Ratna Sari Aira Lani Luz May Teresita Thea Zena Hla Khin Mya
Nwe Thiri Win Abena Abeni Adaeze Adwoa Afia Akua Ama Amina Amara Azuka Binta Ebele Efua Esi Folami Funmi Ife Ifeoma Imani Lerato Masego Nala Nana Nia
Nneka Ola Sade Sola Tumi Yemi Yewande Zola Zuri Almaz Aster Desta Hirut Liya Meron Mulu Selam Awa Fanta Fatou Kadi Mame Mariama Ndeye Rokhaya Sira
Aroha Kiri Mere Moana Whetu Ailani Kailani Kiana Leilani Malia Nohea Pua Teuila Vaea
Ottilie Marisol Thandiwe Brigitta
`.trim().split(/\s+/));
const MEN = new Set(`
Tom Noah Oscar Lucas Emil Viktor Felix Anton Magnus Karl Otto Aksel Hugo Theo Aaron Abel Adam Adrian Aidan Alan Albert Alex Alfred Allan Alonso Alvin
Andre Andres Ansel Arlo Arthur August Axel Ben Benny Bill Boris Brian Bruno Caleb Callum Carl Carlos Cesar Chris Cian Colin Conrad Craig Damon Dan
Daniel Dante Dario David Denis Diego Dylan Earl Edgar Edward Einar Enzo Eric Erik Ethan Evan Fabian Finn Frank Fred Gabriel Gael George Gustav Hans
Harold Harry Henry Ian Isaac Ivan Ivo Jack Jacob Jaime James Jan Javier Jean Joel John Jonas Jorge Jose Juan Jude Kai Ken Kevin Kian Klaus Lars Leo
Leon Liam Luca Luis Manuel Marco Mario Mark Martin Mateo Max Milo Nico Noel Nolan Oliver Owen Pablo Paul Pedro Peter Philip Piero Rafael Ralph Raul
Rene Robin Ronan Roy Ruben Ryan Sam Saul Sean Sergio Seth Shane Silas Simon Steve Sven Tobias Tony Tristan Troy Viggo Wade Walter Will Wyatt Arne Dag
Esben Frode Goran Henrik Jens Kalle Lasse Malte Nils Per Rasmus Rune Sten Eero Eino Jari Juha Lauri Matti Teemu Veli Angus Bryn Euan Fionn Niall Rhys
Rory Domenico Elio Etienne Gaston Giacomo Gio Inigo Lucio Remy Rocco Sacha Sandro Thiago Yves Ilya Luka Marek Milan Misha Nikita Pavel Radek Tomas
Adil Ahmad Akram Ali Amir Anas Aziz Bilal Farid Firas Hadi Hamza Hasan Hassan Jamal Karim Khaled Malik Mazen Munir Nabil Nadim Nasir Nizar Omar Rami
Salim Sami Samir Selim Tahir Walid Yasin Yasir Youssef Zain Arash Azad Farhad Nima Reza Sina Avi Aviv Eli Eitan Ezra Gal Idan Lior Oren Ronen Shai Tal
Yoav Ziv Bora Cem Deniz Emre Evren Eymen Kemal Mert Murat Ozan Serkan Tunc Umut Yigit Zeki Alim Arman Ayan Azamat Damir Daniyar Ruslan Aarav Abhay
Ajay Akash Amit Anil Anmol Anup Arjun Arun Ashok Bala Dev Dhruv Gopal Hari Harish Kamal Kiran Kunal Manoj Mohan Neel Nikhil Nitin Pranav Rahul Raj
Rajan Rajiv Rakesh Ravi Rishi Rohit Sagar Sanjay Sunil Suraj Uday Varun Vijay Vikram Vinay Iqbal Rafi Sajid Usman Zia Dilan Nalin Nimal Saman Aki
Akira Haru Hiro Jun Kenji Koji Naoki Nori Ren Riku Rio Sora Taichi Taro Tomo Yori Bao Bo Chen Hao Lei Min Ming Rui Tao Tian Wei Wen Yi Yong Yuan Dae
Jae Joon Taeyang Binh Duc Khanh Lam Long Nam Son Tuan Vinh Chai Niran Aditya Agung Bayu Budi Fajar Made Raden Rizal Surya Wayan Adi Aung Soe Thant Tun
Zaw Ade Amadi Ayo Ayodele Chidi Chima Femi Ikenna Jelani Juma Kato Kofi Kojo Kwame Kwesi Mandla Obi Olu Sefu Tayo Tendai Thabo Uche Alem Dawit Kebede
Mesfin Tadesse Tesfay Zelalem Cheikh Demba Ibra Issa Lamine Moussa Ousmane Sadio Salif Samba Hemi Manaia Nikau Rangi Rawiri Tane Kaleo Keanu Keola
Liko Manu Tasi
Kwabena Ignatius
`.trim().split(/\s+/));

/** The body for a name as the office writes it ("Ada", "Ada 2", "Ada (earlier)"); null for one on neither list. */
export function bodyOf(name: string): "m" | "w" | null {
  const first = name.trim().split(/[\s(]/)[0]!;
  return WOMEN.has(first) ? "w" : MEN.has(first) ? "m" : null;
}
